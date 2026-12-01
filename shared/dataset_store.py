"""Dataset resolution helper supporting DATA_SOURCE=local|s3."""

from __future__ import annotations
import os
from pathlib import Path
from typing import Iterable, Optional

FPE_DATASET_OBJECT = "ground-handling/airport_ground_handling_dataset-main/files/FPE.csv"
MENDELEY_DATASET_OBJECT = (
    "turnaround-ml/JATM_20_Stand_Final_Supplement_Archive/input/"
    "final_model_ready_turnarounds_PROVISIONAL_20_STANDS.csv"
)

REQUIRED_DATASET_OBJECTS = (
    FPE_DATASET_OBJECT,
    MENDELEY_DATASET_OBJECT,
)

ALTERNATE_BENCHMARK_OBJECTS = (
    "ground-handling/airport_ground_handling_dataset-main/files/FE.csv",
    "ground-handling/airport_ground_handling_dataset-main/files/FU.csv",
    "ground-handling/airport_ground_handling_dataset-main/files/PE.csv",
    "ground-handling/airport_ground_handling_dataset-main/files/PPU.csv",
    "ground-handling/airport_ground_handling_dataset-main/files/PU.csv",
)

DEFAULT_DATASET_OBJECTS = REQUIRED_DATASET_OBJECTS + ALTERNATE_BENCHMARK_OBJECTS


def _is_missing_s3_object_error(exc: Exception) -> bool:
    """Return True strictly for S3 404/NoSuchKey/NotFound errors (never AccessDenied)."""
    resp = getattr(exc, "response", None)
    if isinstance(resp, dict):
        code = str((resp.get("Error") or {}).get("Code", ""))
        status = (resp.get("ResponseMetadata") or {}).get("HTTPStatusCode")
        return code in {"404", "NoSuchKey", "NotFound"} or status == 404
    return False


def _download_object(s3_client, bucket: str, key: str, dest: Path) -> None:
    if dest.exists() and dest.stat().st_size > 0:
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp_dest = dest.with_suffix(dest.suffix + ".part")
    try:
        s3_client.download_file(bucket, key, str(tmp_dest))
        tmp_dest.replace(dest)
    except Exception:
        if tmp_dest.exists():
            tmp_dest.unlink(missing_ok=True)
        raise


def resolve_data_root(
    s3_client=None,
    required_objects: Optional[Iterable[str]] = None,
    optional_objects: Optional[Iterable[str]] = None,
) -> str:
    """
    Resolve directory containing dataset CSVs.
    - DATA_SOURCE=local (default): returns DATA_ROOT (default 'data/raw').
    - DATA_SOURCE=s3: downloads required objects (FPE.csv + Mendeley CSV) and available
      alternate benchmark CSVs from DATA_BUCKET/DATA_PREFIX to DATA_CACHE_DIR.
    """
    source = os.environ.get("DATA_SOURCE", "local").strip().lower()
    if source == "local":
        return os.environ.get("DATA_ROOT", "data/raw")
    if source != "s3":
        raise ValueError(f"Unsupported DATA_SOURCE={source!r}; expected 'local' or 's3'")

    bucket = os.environ.get("DATA_BUCKET", "").strip()
    if not bucket:
        raise ValueError("DATA_BUCKET must be set when DATA_SOURCE=s3")

    prefix = os.environ.get("DATA_PREFIX", "").strip("/")
    cache_dir = Path(os.environ.get("DATA_CACHE_DIR", "/tmp/airportops_data"))
    cache_dir.mkdir(parents=True, exist_ok=True)

    if s3_client is None:
        import boto3
        s3_client = boto3.client("s3", region_name=os.environ.get("AWS_REGION", "us-east-1"))

    if required_objects is None:
        req_list = tuple(REQUIRED_DATASET_OBJECTS)
        opt_list = tuple(ALTERNATE_BENCHMARK_OBJECTS if optional_objects is None else optional_objects)
    else:
        req_list = tuple(required_objects)
        opt_list = tuple(optional_objects or ())

    for rel in req_list:
        rel_clean = rel.lstrip("/")
        key = f"{prefix}/{rel_clean}" if prefix else rel_clean
        _download_object(s3_client, bucket, key, cache_dir / rel_clean)

    for rel in opt_list:
        rel_clean = rel.lstrip("/")
        key = f"{prefix}/{rel_clean}" if prefix else rel_clean
        try:
            _download_object(s3_client, bucket, key, cache_dir / rel_clean)
        except Exception as exc:
            if not _is_missing_s3_object_error(exc):
                raise

    return str(cache_dir)
