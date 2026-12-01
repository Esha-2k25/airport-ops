"""Structured JSON stdout logging helper for all AirportOps services and workers."""

from __future__ import annotations
import json
import sys
from datetime import datetime, timezone
from typing import Any, Optional


def log_json(
    service: str,
    event: str,
    *,
    level: str = "INFO",
    worker_id: Optional[str] = None,
    job_id: Optional[str] = None,
    **fields: Any,
) -> None:
    payload: dict[str, Any] = {
        "ts": datetime.now(timezone.utc).isoformat(),
        "level": level,
        "service": service,
        "event": event,
    }
    if worker_id is not None:
        payload["worker_id"] = worker_id
    if job_id is not None:
        payload["job_id"] = job_id
    payload.update(fields)
    stream = sys.stderr if level.upper() in ("ERROR", "CRITICAL") else sys.stdout
    print(json.dumps(payload, default=str), file=stream, flush=True)
