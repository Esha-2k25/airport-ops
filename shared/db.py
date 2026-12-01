"""
PostgreSQL connection and race-safe schema bootstrap helpers using psycopg3.

Supports either DATABASE_URL or individual DB_HOST / DB_PORT / DB_NAME / DB_USER / DB_PASSWORD
and DB_SSLMODE environment variables (falling back to PG* defaults for local dev).
"""

from __future__ import annotations
import os
import time
from contextlib import contextmanager
from pathlib import Path
from typing import TYPE_CHECKING, Iterator
from urllib.parse import quote_plus

if TYPE_CHECKING:
    import psycopg


SCHEMA_PATH = Path(__file__).parent / "schema.sql"
SCHEMA_ADVISORY_LOCK_ID = 742001


def get_database_url() -> str:
    url = os.environ.get("DATABASE_URL")
    if url:
        sslmode = os.environ.get("DB_SSLMODE")
        if sslmode and "sslmode=" not in url:
            sep = "&" if "?" in url else "?"
            return f"{url}{sep}sslmode={sslmode}"
        return url

    host = os.environ.get("DB_HOST") or os.environ.get("PGHOST", "localhost")
    port = os.environ.get("DB_PORT") or os.environ.get("PGPORT", "5432")
    db = os.environ.get("DB_NAME") or os.environ.get("PGDATABASE", "airportops")
    user = os.environ.get("DB_USER") or os.environ.get("PGUSER", "airportops")
    password = os.environ.get("DB_PASSWORD") or os.environ.get("PGPASSWORD", "airportops_dev")
    sslmode = os.environ.get("DB_SSLMODE", "")

    u_enc = quote_plus(user)
    p_enc = quote_plus(password)
    base = f"postgresql://{u_enc}:{p_enc}@{host}:{port}/{db}"
    if sslmode:
        return f"{base}?sslmode={quote_plus(sslmode)}"
    return base


@contextmanager
def get_conn(autocommit: bool = False) -> Iterator["psycopg.Connection"]:
    """Open a psycopg3 connection with dict_row row_factory."""
    import psycopg
    from psycopg.rows import dict_row

    conn = psycopg.connect(get_database_url(), row_factory=dict_row, autocommit=autocommit)
    try:
        yield conn
    finally:
        conn.close()


def init_db(retries: int = 15, delay_s: float = 2.0) -> None:
    """Wait for PostgreSQL readiness and execute schema.sql idempotently under a session advisory lock."""
    sql = SCHEMA_PATH.read_text(encoding="utf-8")
    last_err: Exception | None = None
    for attempt in range(1, retries + 1):
        try:
            with get_conn(autocommit=True) as conn:
                conn.execute("SELECT pg_advisory_lock(%s)", (SCHEMA_ADVISORY_LOCK_ID,))
                try:
                    conn.execute(sql)
                finally:
                    conn.execute("SELECT pg_advisory_unlock(%s)", (SCHEMA_ADVISORY_LOCK_ID,))
            return
        except Exception as exc:
            last_err = exc
            if attempt < retries:
                time.sleep(delay_s)
    raise RuntimeError(f"Failed to initialize PostgreSQL after {retries} attempts: {last_err}")
