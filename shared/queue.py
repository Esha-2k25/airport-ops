"""
Queue adapter abstraction and PostgreSQL-backed local implementation.

Provides a clean interface aligned with AWS SQS semantics so Milestone 4
can add an SqsQueueAdapter without changing worker/API orchestration:
  - Separate typed queues: 'optimization', 'risk', 'analytics_events'
  - Atomic claim with visibility timeout (FOR UPDATE SKIP LOCKED)
  - Bounded retries with automatic dead-letter transition
  - Explicit acknowledgment after durable result persistence

Crash-recovery limitation (documented for local DB adapter):
  If a worker crashes mid-processing without calling ack() or nack(),
  the message remains in 'processing' until `visible_at` expires
  (visibility_timeout_s), after which another worker can reclaim it
  until `attempts >= max_attempts`, when it moves to 'dead_letter'.
"""

from __future__ import annotations
import json
import uuid
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Dict, Optional

from .db import get_conn


QUEUE_OPTIMIZATION = "optimization"
QUEUE_RISK = "risk"
QUEUE_ANALYTICS_EVENTS = "analytics_events"


@dataclass
class QueueMessage:
    id: str
    queue_name: str
    message_id: str
    payload: dict
    attempts: int
    max_attempts: int
    receipt_handle: str


class QueueAdapter(ABC):
    @abstractmethod
    def enqueue(self, queue_name: str, message_id: str, payload: dict, max_attempts: int = 3) -> str:
        """Enqueue a message idempotently by (queue_name, message_id). Returns row/msg ID."""

    @abstractmethod
    def claim(
        self,
        queue_name: str,
        worker_id: str,
        visibility_timeout_s: int = 120,
    ) -> Optional[QueueMessage]:
        """Atomically claim one visible message from `queue_name`, or return None."""

    @abstractmethod
    def ack(self, receipt_handle: str) -> None:
        """Mark a claimed message as completed after durable persistence."""

    @abstractmethod
    def nack(self, receipt_handle: str, error: str, retry_delay_s: int = 2) -> str:
        """Release a failed message for retry or transition to dead_letter. Returns new status."""

    @abstractmethod
    def extend_visibility(self, receipt_handle: str, extra_seconds: int) -> None:
        """Extend the visibility lease for a currently processing message."""


class PostgresQueueAdapter(QueueAdapter):
    """PostgreSQL queue adapter using FOR UPDATE SKIP LOCKED."""

    def enqueue(self, queue_name: str, message_id: str, payload: dict, max_attempts: int = 3) -> str:
        row_id = str(uuid.uuid4())
        with get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO queue_messages (id, queue_name, message_id, payload_json, max_attempts)
                    VALUES (%s, %s, %s, %s::jsonb, %s)
                    ON CONFLICT (queue_name, message_id) DO NOTHING
                    RETURNING id::text AS id
                    """,
                    (row_id, queue_name, message_id, json.dumps(payload), max_attempts),
                )
                row = cur.fetchone()
            conn.commit()
        return row["id"] if row else row_id

    def claim(
        self,
        queue_name: str,
        worker_id: str,
        visibility_timeout_s: int = 120,
    ) -> Optional[QueueMessage]:
        receipt = str(uuid.uuid4())
        with get_conn() as conn:
            with conn.cursor() as cur:
                # First retire expired processing messages that already exhausted max_attempts
                cur.execute(
                    """
                    UPDATE queue_messages
                    SET status = 'dead_letter',
                        last_error = COALESCE(last_error, 'Exceeded max_attempts after visibility expiry'),
                        updated_at = NOW()
                    WHERE queue_name = %s
                      AND status = 'processing'
                      AND visible_at <= NOW()
                      AND attempts >= max_attempts
                    """,
                    (queue_name,),
                )

                # Atomically claim next eligible pending or expired-lease message
                cur.execute(
                    """
                    WITH candidate AS (
                        SELECT id
                        FROM queue_messages
                        WHERE queue_name = %s
                          AND (
                                status = 'pending'
                                OR (status = 'processing' AND visible_at <= NOW())
                              )
                          AND attempts < max_attempts
                          AND visible_at <= NOW()
                        ORDER BY created_at ASC
                        FOR UPDATE SKIP LOCKED
                        LIMIT 1
                    )
                    UPDATE queue_messages q
                    SET status = 'processing',
                        attempts = q.attempts + 1,
                        receipt_handle = %s,
                        claimed_by = %s,
                        visible_at = NOW() + make_interval(secs => %s),
                        updated_at = NOW()
                    FROM candidate
                    WHERE q.id = candidate.id
                    RETURNING q.id::text AS id,
                              q.queue_name,
                              q.message_id,
                              q.payload_json,
                              q.attempts,
                              q.max_attempts,
                              q.receipt_handle
                    """,
                    (queue_name, receipt, worker_id, visibility_timeout_s),
                )
                row = cur.fetchone()
            conn.commit()

        if not row:
            return None
        return QueueMessage(
            id=row["id"],
            queue_name=row["queue_name"],
            message_id=row["message_id"],
            payload=row["payload_json"],
            attempts=row["attempts"],
            max_attempts=row["max_attempts"],
            receipt_handle=row["receipt_handle"],
        )

    def ack(self, receipt_handle: str) -> None:
        with get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE queue_messages
                    SET status = 'completed',
                        updated_at = NOW()
                    WHERE receipt_handle = %s
                      AND status = 'processing'
                    """,
                    (receipt_handle,),
                )
            conn.commit()

    def nack(self, receipt_handle: str, error: str, retry_delay_s: int = 2) -> str:
        with get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE queue_messages
                    SET status = CASE
                            WHEN attempts >= max_attempts THEN 'dead_letter'
                            ELSE 'pending'
                        END,
                        visible_at = CASE
                            WHEN attempts >= max_attempts THEN visible_at
                            ELSE NOW() + make_interval(secs => %s)
                        END,
                        last_error = %s,
                        updated_at = NOW()
                    WHERE receipt_handle = %s
                      AND status = 'processing'
                    RETURNING status
                    """,
                    (retry_delay_s, error[:1000], receipt_handle),
                )
                row = cur.fetchone()
            conn.commit()
        return row["status"] if row else "missing"

    def extend_visibility(self, receipt_handle: str, extra_seconds: int) -> None:
        with get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE queue_messages
                    SET visible_at = NOW() + make_interval(secs => %s),
                        updated_at = NOW()
                    WHERE receipt_handle = %s
                      AND status = 'processing'
                    """,
                    (extra_seconds, receipt_handle),
                )
            conn.commit()

    def stats(self, queue_name: Optional[str] = None) -> Dict[str, dict]:
        with get_conn() as conn:
            with conn.cursor() as cur:
                if queue_name:
                    cur.execute(
                        """
                        SELECT queue_name, status, COUNT(*)::int AS cnt
                        FROM queue_messages
                        WHERE queue_name = %s
                        GROUP BY queue_name, status
                        """,
                        (queue_name,),
                    )
                else:
                    cur.execute(
                        """
                        SELECT queue_name, status, COUNT(*)::int AS cnt
                        FROM queue_messages
                        GROUP BY queue_name, status
                        """
                    )
                rows = cur.fetchall()
        out: Dict[str, dict] = {}
        for r in rows:
            out.setdefault(r["queue_name"], {})[r["status"]] = r["cnt"]
        return out
