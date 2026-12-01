"""Offline unit tests for cloud taskdefs, DB/queue config validation, and S3 dataset_store via moto."""

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import boto3
from botocore.exceptions import ClientError
from moto import mock_aws

from engine.loader import find_csv
from services.analytics_service.mendeley import _find_mendeley_csv
from shared.dataset_store import (
    FPE_DATASET_OBJECT,
    MENDELEY_DATASET_OBJECT,
    resolve_data_root,
)
from shared.db import get_database_url
from shared.queue import get_queue_adapter, validate_cloud_config


ROOT_DIR = Path(__file__).resolve().parent.parent
TASKDEF_DIR = ROOT_DIR / "deploy" / "taskdefs"


def _taskdef_env(filename: str) -> tuple[dict, dict[str, str]]:
    data = json.loads((TASKDEF_DIR / filename).read_text(encoding="utf-8"))
    cdef = data["containerDefinitions"][0]
    env = {item["name"]: item["value"] for item in cdef.get("environment", [])}
    for sec in cdef.get("secrets", []):
        env[sec["name"]] = sec["valueFrom"]
    return data, env


class TestDeployConfig(unittest.TestCase):
    def test_db_url_from_split_env(self):
        orig = dict(os.environ)
        try:
            for k in ("DATABASE_URL", "PGHOST", "PGPORT", "PGDATABASE", "PGUSER", "PGPASSWORD"):
                os.environ.pop(k, None)
            os.environ["DB_HOST"] = "rds.internal.local"
            os.environ["DB_PORT"] = "5433"
            os.environ["DB_NAME"] = "prod_db"
            os.environ["DB_USER"] = "app_user"
            os.environ["DB_PASSWORD"] = "s@fe#pw"
            os.environ["DB_SSLMODE"] = "require"
            url = get_database_url()
            self.assertIn("rds.internal.local:5433/prod_db", url)
            self.assertIn("sslmode=require", url)
            self.assertIn("s%40fe%23pw", url)
        finally:
            os.environ.clear()
            os.environ.update(orig)

    def test_all_ecs_taskdefs_match_service_requirements(self):
        mapping = {
            "operations-api.json": "operations_api",
            "analytics-service.json": "analytics_service",
            "optimization-worker.json": "optimization_worker",
            "risk-worker.json": "risk_worker",
            "frontend.json": "frontend",
        }
        for filename, svc in mapping.items():
            raw, env = _taskdef_env(filename)
            errs = validate_cloud_config(svc, env)
            self.assertEqual(errs, [], f"{filename} validation errors: {errs}")
            if svc != "frontend":
                secrets = {s["name"]: s["valueFrom"] for s in raw["containerDefinitions"][0].get("secrets", [])}
                self.assertTrue(secrets.get("DB_USER", "").endswith(":username::"))
                self.assertTrue(secrets.get("DB_PASSWORD", "").endswith(":password::"))

        _, an_env = _taskdef_env("analytics-service.json")
        self.assertEqual(an_env.get("QUEUE_BACKEND"), "sqs")
        self.assertEqual(an_env.get("REPORT_BACKEND"), "s3")
        self.assertEqual(an_env.get("DATA_SOURCE"), "s3")

    def test_validate_cloud_config_detects_mismatches_and_missing_vars(self):
        _, an_env = _taskdef_env("analytics-service.json")
        bad_an = dict(an_env)
        bad_an.pop("QUEUE_BACKEND", None)
        errs = validate_cloud_config("analytics_service", bad_an)
        self.assertTrue(any("mismatched backends" in e or "expected 'sqs'" in e for e in errs), errs)

        _, opt_env = _taskdef_env("optimization-worker.json")
        bad_opt = dict(opt_env)
        bad_opt["EVENTS_BACKEND"] = "postgres"
        errs = validate_cloud_config("optimization_worker", bad_opt)
        self.assertTrue(any("mismatched backends" in e for e in errs), errs)

        missing_q = dict(opt_env)
        missing_q.pop("OPT_QUEUE_URL")
        errs = validate_cloud_config("optimization_worker", missing_q)
        self.assertTrue(any("OPT_QUEUE_URL" in e for e in errs), errs)

        missing_sns = dict(opt_env)
        missing_sns.pop("SNS_TOPIC_ARN")
        errs = validate_cloud_config("optimization_worker", missing_sns)
        self.assertTrue(any("SNS_TOPIC_ARN" in e for e in errs), errs)

        _, op_env = _taskdef_env("operations-api.json")
        missing_bucket = dict(op_env)
        missing_bucket.pop("DATA_BUCKET")
        errs = validate_cloud_config("operations_api", missing_bucket)
        self.assertTrue(any("DATA_BUCKET" in e for e in errs), errs)

        orig = dict(os.environ)
        try:
            os.environ["QUEUE_BACKEND"] = "invalid_backend"
            with self.assertRaises(ValueError):
                get_queue_adapter()
        finally:
            os.environ.clear()
            os.environ.update(orig)

    @mock_aws
    def test_dataset_store_s3_downloads_required_datasets_and_alternates(self):
        orig = dict(os.environ)
        try:
            s3 = boto3.client("s3", region_name="us-east-1")
            s3.create_bucket(Bucket="mock-airportops-data")
            s3.put_object(
                Bucket="mock-airportops-data",
                Key=f"datasets/{FPE_DATASET_OBJECT}",
                Body=b"idOperation,operationName\n1,Unload\n",
            )
            s3.put_object(
                Bucket="mock-airportops-data",
                Key=f"datasets/{MENDELEY_DATASET_OBJECT}",
                Body=b"aircraft_type,stand,turnaround_minutes\nA320,1,60\n",
            )
            s3.put_object(
                Bucket="mock-airportops-data",
                Key="datasets/ground-handling/airport_ground_handling_dataset-main/files/FE.csv",
                Body=b"idOperation,operationName\n2,Clean\n",
            )

            with tempfile.TemporaryDirectory() as tmp:
                os.environ["DATA_SOURCE"] = "s3"
                os.environ["DATA_BUCKET"] = "mock-airportops-data"
                os.environ["DATA_PREFIX"] = "datasets"
                os.environ["DATA_CACHE_DIR"] = tmp
                root = resolve_data_root(s3_client=s3)
                self.assertEqual(root, tmp)
                self.assertTrue(os.path.isfile(find_csv(root, "FPE.csv")))
                self.assertTrue(os.path.isfile(find_csv(root, "FE.csv")))
                self.assertTrue(os.path.isfile(_find_mendeley_csv(root)))
        finally:
            os.environ.clear()
            os.environ.update(orig)

    @mock_aws
    def test_dataset_store_s3_requires_fpe_and_mendeley(self):
        orig = dict(os.environ)
        try:
            s3 = boto3.client("s3", region_name="us-east-1")
            s3.create_bucket(Bucket="mock-airportops-data")
            # Only FPE present -> missing Mendeley must raise
            s3.put_object(
                Bucket="mock-airportops-data",
                Key=f"datasets/{FPE_DATASET_OBJECT}",
                Body=b"idOperation,operationName\n1,Unload\n",
            )
            with tempfile.TemporaryDirectory() as tmp:
                os.environ["DATA_SOURCE"] = "s3"
                os.environ["DATA_BUCKET"] = "mock-airportops-data"
                os.environ["DATA_PREFIX"] = "datasets"
                os.environ["DATA_CACHE_DIR"] = tmp
                with self.assertRaises(ClientError):
                    resolve_data_root(s3_client=s3)

            # Empty bucket -> missing FPE must raise
            s3.delete_object(Bucket="mock-airportops-data", Key=f"datasets/{FPE_DATASET_OBJECT}")
            with tempfile.TemporaryDirectory() as tmp:
                os.environ["DATA_CACHE_DIR"] = tmp
                with self.assertRaises(ClientError):
                    resolve_data_root(s3_client=s3)
        finally:
            os.environ.clear()
            os.environ.update(orig)

    def test_dataset_store_does_not_swallow_access_denied(self):
        orig = dict(os.environ)
        try:
            mock_s3 = MagicMock()

            def _side_effect(bucket, key, dest):
                if key.endswith("FE.csv"):
                    raise ClientError(
                        {"Error": {"Code": "AccessDenied", "Message": "Access Denied"}, "ResponseMetadata": {"HTTPStatusCode": 403}},
                        "GetObject",
                    )
                Path(dest).write_bytes(b"ok\n")

            mock_s3.download_file.side_effect = _side_effect
            with tempfile.TemporaryDirectory() as tmp:
                os.environ["DATA_SOURCE"] = "s3"
                os.environ["DATA_BUCKET"] = "mock-airportops-data"
                os.environ["DATA_PREFIX"] = "datasets"
                os.environ["DATA_CACHE_DIR"] = tmp
                with self.assertRaises(ClientError):
                    resolve_data_root(s3_client=mock_s3)
        finally:
            os.environ.clear()
            os.environ.update(orig)


if __name__ == "__main__":
    unittest.main(verbosity=2)
