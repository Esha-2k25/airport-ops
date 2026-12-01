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
import os
import uuid
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Any, Dict, List, Mapping, Optional

from .db import get_conn


QUEUE_OPTIMIZATION = "optimization"
QUEUE_RISK = "risk"
QUEUE_ANALYTICS_EVENTS = "analytics_events"

QUEUE_DLQ_ENV = {
    QUEUE_OPTIMIZATION: "OPT_DLQ_URL",
    QUEUE_RISK: "RISK_DLQ_URL",
    QUEUE_ANALYTICS_EVENTS: "ANALYTICS_DLQ_URL",
}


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


def parse_event_body(raw_body: str) -> Dict[str, Any]:
    """Parse raw UUID body, raw JSON event, or SNS JSON notification envelope."""
    s = (raw_body or "").strip()
    try:
        uid = str(uuid.UUID(s))
        return {"job_id": uid}
    except ValueError:
        pass

    data = json.loads(s)
    if isinstance(data, dict) and data.get("Type") == "Notification" and "Message" in data:
        return parse_event_body(str(data["Message"]))
    if isinstance(data, dict):
        return data
    raise ValueError(f"Unsupported message body: {raw_body!r}")


class SqsQueueAdapter(QueueAdapter):
    """
    AWS SQS adapter implementing long polling, UUID-only work messages,
    visibility-based redelivery, and DLQ via SQS RedrivePolicy.
    """

    def __init__(
        self,
        queue_urls: Optional[Dict[str, str]] = None,
        dlq_urls: Optional[Dict[str, str]] = None,
        sqs_client=None,
        wait_time_s: Optional[int] = None,
    ) -> None:
        self.queue_urls = queue_urls or {
            QUEUE_OPTIMIZATION: os.environ.get("OPT_QUEUE_URL", ""),
            QUEUE_RISK: os.environ.get("RISK_QUEUE_URL", ""),
            QUEUE_ANALYTICS_EVENTS: os.environ.get("ANALYTICS_QUEUE_URL", ""),
        }
        self.dlq_urls = dlq_urls or {
            QUEUE_OPTIMIZATION: os.environ.get("OPT_DLQ_URL", ""),
            QUEUE_RISK: os.environ.get("RISK_DLQ_URL", ""),
            QUEUE_ANALYTICS_EVENTS: os.environ.get("ANALYTICS_DLQ_URL", ""),
        }
        self._sqs = sqs_client
        self.wait_time_s = int(
            wait_time_s if wait_time_s is not None else os.environ.get("SQS_WAIT_TIME_S", "20")
        )

    @property
    def sqs(self):
        if self._sqs is None:
            import boto3
            self._sqs = boto3.client("sqs", region_name=os.environ.get("AWS_REGION", "us-east-1"))
        return self._sqs

    def _url_for(self, queue_name: str) -> str:
        url = self.queue_urls.get(queue_name, "")
        if not url:
            raise ValueError(f"Missing SQS queue URL for queue={queue_name!r}")
        return url

    def _split_handle(self, receipt_handle: str) -> tuple[str, str]:
        if "::" not in receipt_handle:
            raise ValueError(f"Malformed SQS composite receipt_handle: {receipt_handle!r}")
        q_name, raw_handle = receipt_handle.split("::", 1)
        return self._url_for(q_name), raw_handle

    def enqueue(self, queue_name: str, message_id: str, payload: dict, max_attempts: int = 3) -> str:
        url = self._url_for(queue_name)
        if queue_name in (QUEUE_OPTIMIZATION, QUEUE_RISK) and "job_id" in payload:
            body = str(payload["job_id"])
        else:
            body = json.dumps(payload)
        resp = self.sqs.send_message(QueueUrl=url, MessageBody=body)
        return str(resp.get("MessageId", message_id))

    def claim(
        self,
        queue_name: str,
        worker_id: str,
        visibility_timeout_s: int = 120,
    ) -> Optional[QueueMessage]:
        url = self._url_for(queue_name)
        resp = self.sqs.receive_message(
            QueueUrl=url,
            MaxNumberOfMessages=1,
            WaitTimeSeconds=self.wait_time_s,
            VisibilityTimeout=visibility_timeout_s,
            AttributeNames=["ApproximateReceiveCount"],
        )
        msgs = resp.get("Messages") or []
        if not msgs:
            return None
        m = msgs[0]
        attrs = m.get("Attributes") or {}
        attempts = int(attrs.get("ApproximateReceiveCount", "1"))
        payload = parse_event_body(m["Body"])
        return QueueMessage(
            id=str(m["MessageId"]),
            queue_name=queue_name,
            message_id=str(payload.get("job_id", m["MessageId"])),
            payload=payload,
            attempts=attempts,
            max_attempts=3,
            receipt_handle=f"{queue_name}::{m['ReceiptHandle']}",
        )

    def ack(self, receipt_handle: str) -> None:
        url, raw = self._split_handle(receipt_handle)
        self.sqs.delete_message(QueueUrl=url, ReceiptHandle=raw)

    def nack(self, receipt_handle: str, error: str, retry_delay_s: int = 2) -> str:
        url, raw = self._split_handle(receipt_handle)
        self.sqs.change_message_visibility(QueueUrl=url, ReceiptHandle=raw, VisibilityTimeout=max(0, int(retry_delay_s)))
        return "pending"

    def extend_visibility(self, receipt_handle: str, extra_seconds: int) -> None:
        url, raw = self._split_handle(receipt_handle)
        self.sqs.change_message_visibility(QueueUrl=url, ReceiptHandle=raw, VisibilityTimeout=max(1, int(extra_seconds)))

    def inspect_dlq(
        self,
        queue_name: str,
        dlq_url: Optional[str] = None,
        visibility_timeout_s: int = 30,
        max_messages: int = 10,
    ) -> List[QueueMessage]:
        """Poll dead-letter messages (without deleting them) so DB status can be reconciled."""
        target_url = (dlq_url if dlq_url is not None else self.dlq_urls.get(queue_name, "")).strip()
        if not target_url:
            return []
        resp = self.sqs.receive_message(
            QueueUrl=target_url,
            MaxNumberOfMessages=max(1, min(10, int(max_messages))),
            WaitTimeSeconds=0,
            VisibilityTimeout=max(0, int(visibility_timeout_s)),
            AttributeNames=["ApproximateReceiveCount"],
        )
        out: List[QueueMessage] = []
        for m in resp.get("Messages") or []:
            attrs = m.get("Attributes") or {}
            attempts = int(attrs.get("ApproximateReceiveCount", "1"))
            payload = parse_event_body(m["Body"])
            out.append(
                QueueMessage(
                    id=str(m["MessageId"]),
                    queue_name=queue_name,
                    message_id=str(payload.get("job_id", m["MessageId"])),
                    payload=payload,
                    attempts=attempts,
                    max_attempts=3,
                    receipt_handle=f"{queue_name}::dlq::{m['ReceiptHandle']}",
                )
            )
        return out

    def stats(self, queue_name: Optional[str] = None) -> Dict[str, dict]:
        return {}


def get_queue_adapter() -> QueueAdapter:
    backend = os.environ.get("QUEUE_BACKEND", "postgres").strip().lower()
    if backend == "sqs":
        return SqsQueueAdapter()
    if backend == "postgres":
        return PostgresQueueAdapter()
    raise ValueError(f"Unsupported QUEUE_BACKEND={backend!r}; expected 'postgres' or 'sqs'")


def validate_cloud_config(service_name: str, environ: Optional[Mapping[str, str]] = None) -> List[str]:
    """
    Validate environment variables for an AirportOps service (detect mismatched queue/event
    backends and missing required cloud/DB variables). Returns a list of error strings.
    """
    env = dict(os.environ if environ is None else environ)
    errors: List[str] = []

    if service_name == "frontend":
        mode = env.get("NGINX_MODE", "compose").strip().lower()
        if mode not in ("compose", "ecs"):
            errors.append(f"frontend: invalid NGINX_MODE={mode!r}")
        return errors

    valid_services = {"operations_api", "analytics_service", "optimization_worker", "risk_worker"}
    if service_name not in valid_services:
        return [f"Unknown service_name={service_name!r}"]

    if not env.get("DATABASE_URL", "").strip():
        for k in ("DB_HOST", "DB_PORT", "DB_NAME", "DB_USER", "DB_PASSWORD"):
            if not env.get(k, "").strip():
                errors.append(f"{service_name}: missing database env var {k}")

    q_backend = env.get("QUEUE_BACKEND", "postgres").strip().lower()
    e_backend = env.get("EVENTS_BACKEND", "postgres").strip().lower()

    if q_backend not in ("postgres", "sqs"):
        errors.append(f"{service_name}: unsupported QUEUE_BACKEND={q_backend!r}")
    if e_backend not in ("postgres", "sns"):
        errors.append(f"{service_name}: unsupported EVENTS_BACKEND={e_backend!r}")

    if service_name in ("optimization_worker", "risk_worker"):
        if (q_backend == "sqs") != (e_backend == "sns"):
            errors.append(
                f"{service_name}: mismatched backends QUEUE_BACKEND={q_backend!r} with EVENTS_BACKEND={e_backend!r}"
            )
    if service_name == "analytics_service" and e_backend == "sns" and q_backend != "sqs":
        errors.append(
            f"{service_name}: mismatched backends EVENTS_BACKEND='sns' requires QUEUE_BACKEND='sqs' (got {q_backend!r})"
        )

    if q_backend != "sqs":
        for qvar in ("OPT_QUEUE_URL", "RISK_QUEUE_URL", "ANALYTICS_QUEUE_URL"):
            if env.get(qvar, "").strip():
                errors.append(f"{service_name}: {qvar} is set while QUEUE_BACKEND={q_backend!r} (expected 'sqs')")
    if e_backend != "sns" and env.get("SNS_TOPIC_ARN", "").strip():
        errors.append(f"{service_name}: SNS_TOPIC_ARN is set while EVENTS_BACKEND={e_backend!r} (expected 'sns')")

    if q_backend == "sqs":
        if not env.get("AWS_REGION", "").strip():
            errors.append(f"{service_name}: missing AWS_REGION for QUEUE_BACKEND='sqs'")
        req_q = {
            "operations_api": ("OPT_QUEUE_URL", "RISK_QUEUE_URL"),
            "optimization_worker": ("OPT_QUEUE_URL",),
            "risk_worker": ("RISK_QUEUE_URL",),
            "analytics_service": ("ANALYTICS_QUEUE_URL",),
        }[service_name]
        for qvar in req_q:
            if not env.get(qvar, "").strip():
                errors.append(f"{service_name}: missing required {qvar} for QUEUE_BACKEND='sqs'")

    if e_backend == "sns" and service_name in ("optimization_worker", "risk_worker"):
        if not env.get("SNS_TOPIC_ARN", "").strip():
            errors.append(f"{service_name}: missing required SNS_TOPIC_ARN for EVENTS_BACKEND='sns'")

    data_src = env.get("DATA_SOURCE", "local").strip().lower()
    if service_name in ("operations_api", "analytics_service"):
        if data_src not in ("local", "s3"):
            errors.append(f"{service_name}: unsupported DATA_SOURCE={data_src!r}")
        elif data_src == "s3":
            if not env.get("DATA_BUCKET", "").strip():
                errors.append(f"{service_name}: missing DATA_BUCKET for DATA_SOURCE='s3'")
            if not env.get("DATA_PREFIX", "").strip():
                errors.append(f"{service_name}: missing DATA_PREFIX for DATA_SOURCE='s3'")

    if service_name == "analytics_service":
        rep_backend = env.get("REPORT_BACKEND", "local").strip().lower()
        if rep_backend not in ("local", "s3"):
            errors.append(f"{service_name}: unsupported REPORT_BACKEND={rep_backend!r}")
        elif rep_backend == "s3" and not env.get("REPORT_BUCKET", "").strip():
            errors.append(f"{service_name}: missing REPORT_BUCKET for REPORT_BACKEND='s3'")

    return errors


def publish_completion_event(
    queue: QueueAdapter,
    event_payload: Dict[str, Any],
    sns_client=None,
) -> None:
    """Publish job completion event to SNS (when EVENTS_BACKEND=sns) or local analytics_events queue."""
    events_backend = os.environ.get("EVENTS_BACKEND", "postgres").strip().lower()
    if events_backend == "sns":
        topic_arn = os.environ.get("SNS_TOPIC_ARN", "").strip()
        if not topic_arn:
            raise ValueError("SNS_TOPIC_ARN must be set when EVENTS_BACKEND=sns")
        if sns_client is None:
            import boto3
            sns_client = boto3.client("sns", region_name=os.environ.get("AWS_REGION", "us-east-1"))
        sns_client.publish(TopicArn=topic_arn, Message=json.dumps(event_payload))
        return

    queue.enqueue(
        QUEUE_ANALYTICS_EVENTS,
        f"job_completed:{event_payload['job_id']}",
        event_payload,
    )
