"""Export report storage helper supporting REPORT_BACKEND=local|s3 with streaming only (no public URLs)."""

from __future__ import annotations
import os
from pathlib import Path


def store_and_stream_report(
    job_id: str,
    fmt: str,
    content_bytes: bytes,
    s3_client=None,
) -> bytes:
    """
    Persist generated report artifact under local cache or S3 `reports/` prefix and return bytes to stream.
    Never creates presigned or public URLs.
    """
    backend = os.environ.get("REPORT_BACKEND", "local").strip().lower()
    if backend == "local":
        cache_root = os.environ.get("REPORT_CACHE_DIR", "").strip()
        if cache_root:
            out_dir = Path(cache_root) / "reports" / job_id
            out_dir.mkdir(parents=True, exist_ok=True)
            (out_dir / f"report_{job_id}.{fmt}").write_bytes(content_bytes)
        return content_bytes

    if backend != "s3":
        raise ValueError(f"Unsupported REPORT_BACKEND={backend!r}; expected 'local' or 's3'")

    bucket = os.environ.get("REPORT_BUCKET", "").strip()
    if not bucket:
        raise ValueError("REPORT_BUCKET must be set when REPORT_BACKEND=s3")

    if s3_client is None:
        import boto3
        s3_client = boto3.client("s3", region_name=os.environ.get("AWS_REGION", "us-east-1"))

    key = f"reports/{job_id}/report_{job_id}.{fmt}"
    media = "application/json" if fmt == "json" else "text/csv"
    s3_client.put_object(
        Bucket=bucket,
        Key=key,
        Body=content_bytes,
        ContentType=media,
        ServerSideEncryption="AES256",
    )
    obj = s3_client.get_object(Bucket=bucket, Key=key)
    return obj["Body"].read()
