"""
PostgreSQL connection and schema bootstrap helpers using psycopg3.
"""

from __future__ import annotations
import os
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

import psycopg
from psycopg.rows import dict_row


SCHEMA_PATH = Path(__file__).parent / "schema.sql"


def get_database_url() -> str:
    url = os.environ.get("DATABASE_URL")
    if url:
        return url
    host = os.environ.get("PGHOST", "localhost")
    port = os.environ.get("PGPORT", "5432")
    db = os.environ.get("PGDATABASE", "airportops")
    user = os.environ.get("PGUSER", "airportops")
    password = os.environ.get("PGPASSWORD", "airportops_dev")
    return f"postgresql://{user}:{password}@{host}:{port}/{db}"


@contextmanager
def get_conn(autocommit: bool = False) -> Iterator[psycopg.Connection]:
    """Open a psycopg3 connection with dict_row row_factory."""
    conn = psycopg.connect(get_database_url(), row_factory=dict_row, autocommit=autocommit)
    try:
        yield conn
    finally:
        conn.close()


def init_db(retries: int = 15, delay_s: float = 2.0) -> None:
    """Wait for PostgreSQL readiness and execute schema.sql idempotently."""
    sql = SCHEMA_PATH.read_text(encoding="utf-8")
    last_err: Exception | None = None
    for attempt in range(1, retries + 1):
        try:
            with get_conn(autocommit=True) as conn:
                conn.execute(sql)
            return
        except Exception as exc:
            last_err = exc
            if attempt < retries:
                time.sleep(delay_s)
    raise RuntimeError(f"Failed to initialize PostgreSQL after {retries} attempts: {last_err}")
