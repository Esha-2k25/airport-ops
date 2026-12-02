"""Offline AWS adapter & worker reliability tests (SQS, SNS, DLQ, S3) using moto — zero network."""

from __future__ import annotations
import json
import os
import sys
import time
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import boto3
from moto import mock_aws

from services.analytics_service.events import (
    compute_health_status,
    insert_alert,
    poll_one_event_with_status,
)
from shared.queue import (
    QUEUE_ANALYTICS_EVENTS,
    QUEUE_OPTIMIZATION,
    QUEUE_RISK,
    PostgresQueueAdapter,
    SqsQueueAdapter,
    parse_event_body,
    publish_completion_event,
)
from shared.report_store import store_and_stream_report
from shared.worker_runtime import poll_once, reconcile_dlq_jobs


class _InMemoryCursor:
    """Minimal dict_row cursor emulator for testing shared.worker_runtime + alert dedup."""

    def __init__(self, store: dict):
        self.store = store
        self._one = None
        self._many = []

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def execute(self, sql: str, params=()):
        s = " ".join(sql.split())
        jobs = self.store["jobs"]
        alerts = self.store["alerts"]
        now = self.store["now"]

        if "FROM jobs WHERE id = %s FOR UPDATE" in s:
            lease_s, jid = int(params[0]), params[1]
            row = jobs.get(jid)
            if not row:
                self._one = None
            else:
                expired = (now - row["updated_at"]) >= timedelta(seconds=lease_s)
                self._one = {**row, "lease_expired": expired}
        elif s.startswith("UPDATE jobs SET status = 'running'"):
            attempts, worker_id, jid = int(params[0]), params[1], params[2]
            row = jobs[jid]
            row["status"] = "running"
            row["attempts"] = max(row["attempts"], attempts)
            row["worker_id"] = worker_id
            row["started_at"] = row["started_at"] or now
            row["updated_at"] = now
            self._one = dict(row)
        elif "UPDATE jobs SET updated_at = NOW()" in s:
            jid, wid = params
            row = jobs.get(jid)
            if row and row["status"] == "running" and row["worker_id"] == wid:
                row["updated_at"] = now
        elif "UPDATE jobs SET status = %s, error_message = %s" in s:
            status, err, jid = params[0], params[1], params[-1]
            row = jobs.get(jid)
            if row and row["status"] not in ("succeeded", "failed"):
                row["status"] = status
                row["error_message"] = err
                row["finished_at"] = row["finished_at"] or now
                row["updated_at"] = now
        elif "UPDATE jobs SET status = 'failed', error_message = CASE" in s:
            reason_full, reason_short, jid = params
            row = jobs.get(jid)
            if row and row["status"] not in ("succeeded", "failed"):
                row["status"] = "failed"
                cur_err = row["error_message"] or ""
                if not cur_err or cur_err.startswith("Retrying after error:"):
                    row["error_message"] = reason_full
                else:
                    row["error_message"] = f"{cur_err} | {reason_short}"
                row["finished_at"] = row["finished_at"] or now
                row["updated_at"] = now
                self._one = {"id": row["id"], "scenario_id": row["scenario_id"], "job_type": row["job_type"]}
            else:
                self._one = None
        elif "UPDATE jobs SET status = 'failed', error_message = %s" in s:
            err, jid = params
            row = jobs.get(jid)
            if row and row["status"] not in ("succeeded", "failed"):
                row["status"] = "failed"
                row["error_message"] = err
                row["finished_at"] = row["finished_at"] or now
                row["updated_at"] = now
        elif "UPDATE jobs SET status = 'queued'" in s:
            err, jid, wid = params
            row = jobs.get(jid)
            if row and row["status"] == "running" and row["worker_id"] == wid:
                row["status"] = "queued"
                row["error_message"] = err
                row["updated_at"] = now
        elif "FROM jobs j LEFT JOIN queue_messages" in s:
            qname, stale_s = params[0], int(params[1])
            out = []
            for jid, row in jobs.items():
                if row["queue_name"] == qname and row["status"] == "running":
                    if row["attempts"] >= row["max_attempts"] and (now - row["updated_at"]) >= timedelta(seconds=stale_s):
                        out.append({"id": jid})
            self._many = out
        elif s.startswith("INSERT INTO alerts"):
            _aid, jid, sid, dkey, sev, atype, title, msg, meta = params
            if dkey not in alerts:
                alerts[dkey] = {
                    "job_id": jid,
                    "scenario_id": sid,
                    "dedup_key": dkey,
                    "severity": sev,
                    "alert_type": atype,
                    "title": title,
                    "message": msg,
                }
        elif s.startswith("SELECT 1 AS ok"):
            self._one = {"ok": 1}

    def fetchone(self):
        return self._one

    def fetchall(self):
        return list(self._many)


class _InMemoryConn:
    def __init__(self, store: dict):
        self.store = store

    def cursor(self):
        return _InMemoryCursor(self.store)

    def commit(self):
        pass


def _make_store():
    return {
        "jobs": {},
        "alerts": {},
        "now": datetime.now(timezone.utc),
    }


class TestAwsAdapters(unittest.TestCase):
    @mock_aws
    def test_sqs_uuid_only_long_poll_and_redelivery(self):
        sqs = boto3.client("sqs", region_name="us-east-1")
        dlq = sqs.create_queue(QueueName="opt-dlq")
        dlq_arn = sqs.get_queue_attributes(QueueUrl=dlq["QueueUrl"], AttributeNames=["QueueArn"])["Attributes"]["QueueArn"]
        opt_q = sqs.create_queue(
            QueueName="opt-queue",
            Attributes={"RedrivePolicy": json.dumps({"deadLetterTargetArn": dlq_arn, "maxReceiveCount": "3"})},
        )["QueueUrl"]
        risk_q = sqs.create_queue(QueueName="risk-queue")["QueueUrl"]
        an_q = sqs.create_queue(QueueName="analytics-queue")["QueueUrl"]

        adapter = SqsQueueAdapter(
            queue_urls={QUEUE_OPTIMIZATION: opt_q, QUEUE_RISK: risk_q, QUEUE_ANALYTICS_EVENTS: an_q},
            sqs_client=sqs,
            wait_time_s=0,
        )
        self.assertEqual(SqsQueueAdapter(queue_urls={QUEUE_OPTIMIZATION: opt_q}, sqs_client=sqs).wait_time_s, 20)

        job_id = str(uuid.uuid4())
        adapter.enqueue(QUEUE_OPTIMIZATION, job_id, {"job_id": job_id, "job_type": "schedule"})

        msg1 = adapter.claim(QUEUE_OPTIMIZATION, "w1", visibility_timeout_s=1)
        self.assertIsNotNone(msg1)
        self.assertEqual(msg1.payload["job_id"], job_id)

        adapter.nack(msg1.receipt_handle, "interrupted", retry_delay_s=0)
        time.sleep(1.05)
        msg2 = adapter.claim(QUEUE_OPTIMIZATION, "w2", visibility_timeout_s=30)
        self.assertIsNotNone(msg2)
        self.assertEqual(msg2.payload["job_id"], job_id)
        self.assertEqual(msg2.attempts, 2)

        adapter.ack(msg2.receipt_handle)
        self.assertIsNone(adapter.claim(QUEUE_OPTIMIZATION, "w2", visibility_timeout_s=10))

    @mock_aws
    def test_sns_to_sqs_handles_envelope_and_raw_delivery(self):
        sns = boto3.client("sns", region_name="us-east-1")
        sqs = boto3.client("sqs", region_name="us-east-1")
        topic_arn = sns.create_topic(Name="airportops-events")["TopicArn"]

        q_env = sqs.create_queue(QueueName="an-envelope")["QueueUrl"]
        q_env_arn = sqs.get_queue_attributes(QueueUrl=q_env, AttributeNames=["QueueArn"])["Attributes"]["QueueArn"]
        sns.subscribe(TopicArn=topic_arn, Protocol="sqs", Endpoint=q_env_arn)

        q_raw = sqs.create_queue(QueueName="an-raw")["QueueUrl"]
        q_raw_arn = sqs.get_queue_attributes(QueueUrl=q_raw, AttributeNames=["QueueArn"])["Attributes"]["QueueArn"]
        sns.subscribe(
            TopicArn=topic_arn,
            Protocol="sqs",
            Endpoint=q_raw_arn,
            Attributes={"RawMessageDelivery": "true"},
        )

        job_id = str(uuid.uuid4())
        orig = dict(os.environ)
        try:
            os.environ["EVENTS_BACKEND"] = "sns"
            os.environ["SNS_TOPIC_ARN"] = topic_arn
            publish_completion_event(
                PostgresQueueAdapter(),
                {"event_type": "job_completed", "job_id": job_id, "status": "succeeded"},
                sns_client=sns,
            )
        finally:
            os.environ.clear()
            os.environ.update(orig)

        env_msg = sqs.receive_message(QueueUrl=q_env, MaxNumberOfMessages=1)["Messages"][0]
        raw_msg = sqs.receive_message(QueueUrl=q_raw, MaxNumberOfMessages=1)["Messages"][0]
        self.assertEqual(parse_event_body(env_msg["Body"])["job_id"], job_id)
        self.assertEqual(parse_event_body(raw_msg["Body"])["job_id"], job_id)

    @mock_aws
    def test_s3_report_backend_private_stream(self):
        s3 = boto3.client("s3", region_name="us-east-1")
        s3.create_bucket(Bucket="airportops-reports-priv")
        job_id = str(uuid.uuid4())
        payload = json.dumps({"job_id": job_id, "ok": True}).encode("utf-8")

        orig = dict(os.environ)
        try:
            os.environ["REPORT_BACKEND"] = "s3"
            os.environ["REPORT_BUCKET"] = "airportops-reports-priv"
            streamed = store_and_stream_report(job_id, "json", payload, s3_client=s3)
            self.assertEqual(streamed, payload)
            objs = s3.list_objects_v2(Bucket="airportops-reports-priv", Prefix="reports/")["Contents"]
            self.assertEqual(objs[0]["Key"], f"reports/{job_id}/report_{job_id}.json")
        finally:
            os.environ.clear()
            os.environ.update(orig)

    @mock_aws
    def test_duplicate_delivery_skips_recompute_and_dedups_alerts(self):
        sqs = boto3.client("sqs", region_name="us-east-1")
        sns = boto3.client("sns", region_name="us-east-1")
        opt_q = sqs.create_queue(QueueName="opt-q")["QueueUrl"]
        an_q = sqs.create_queue(QueueName="an-q")["QueueUrl"]
        an_arn = sqs.get_queue_attributes(QueueUrl=an_q, AttributeNames=["QueueArn"])["Attributes"]["QueueArn"]
        topic_arn = sns.create_topic(Name="events-t")["TopicArn"]
        sns.subscribe(TopicArn=topic_arn, Protocol="sqs", Endpoint=an_arn, Attributes={"RawMessageDelivery": "true"})

        adapter = SqsQueueAdapter(queue_urls={QUEUE_OPTIMIZATION: opt_q, QUEUE_ANALYTICS_EVENTS: an_q}, sqs_client=sqs, wait_time_s=0)
        store = _make_store()
        job_id = str(uuid.uuid4())
        store["jobs"][job_id] = {
            "id": job_id,
            "scenario_id": str(uuid.uuid4()),
            "job_type": "schedule",
            "queue_name": QUEUE_OPTIMIZATION,
            "input_snapshot_json": {},
            "status": "queued",
            "attempts": 0,
            "max_attempts": 3,
            "worker_id": None,
            "error_message": None,
            "started_at": None,
            "finished_at": None,
            "updated_at": store["now"],
        }

        @contextmanager
        def _fake_conn(autocommit=False):
            yield _InMemoryConn(store)

        exec_calls = []

        def _exec_fn(job):
            exec_calls.append(job["id"])
            return True, None

        orig = dict(os.environ)
        try:
            os.environ["EVENTS_BACKEND"] = "sns"
            os.environ["SNS_TOPIC_ARN"] = topic_arn
            # Simulate SQS delivering the same job message twice
            adapter.enqueue(QUEUE_OPTIMIZATION, job_id, {"job_id": job_id})
            adapter.enqueue(QUEUE_OPTIMIZATION, job_id, {"job_id": job_id})

            with patch("shared.worker_runtime.get_conn", _fake_conn), patch("services.analytics_service.events.get_conn", _fake_conn):
                self.assertTrue(poll_once(adapter, service_name="opt", queue_name=QUEUE_OPTIMIZATION, worker_id="w1", visibility_timeout_s=30, execute_fn=_exec_fn, sns_client=sns))
                self.assertEqual(len(exec_calls), 1)
                self.assertEqual(store["jobs"][job_id]["status"], "succeeded")

                # Duplicate delivery skips recomputation entirely and acks
                self.assertTrue(poll_once(adapter, service_name="opt", queue_name=QUEUE_OPTIMIZATION, worker_id="w2", visibility_timeout_s=30, execute_fn=_exec_fn, sns_client=sns))
                self.assertEqual(len(exec_calls), 1)
                self.assertEqual(store["jobs"][job_id]["status"], "succeeded")

                # Replaying completion alerts twice never duplicates alerts
                insert_alert(job_id, store["jobs"][job_id]["scenario_id"], "info", "schedule_tardiness", "Done", "Msg", {})
                insert_alert(job_id, store["jobs"][job_id]["scenario_id"], "info", "schedule_tardiness", "Done", "Msg", {})
                self.assertEqual(len(store["alerts"]), 1)
        finally:
            os.environ.clear()
            os.environ.update(orig)

    @mock_aws
    def test_post_save_sns_publish_failure_preserves_terminal_status(self):
        sqs = boto3.client("sqs", region_name="us-east-1")
        opt_q = sqs.create_queue(QueueName="opt-fail-pub")["QueueUrl"]
        adapter = SqsQueueAdapter(queue_urls={QUEUE_OPTIMIZATION: opt_q}, sqs_client=sqs, wait_time_s=0)
        store = _make_store()
        job_id = str(uuid.uuid4())
        store["jobs"][job_id] = {
            "id": job_id,
            "scenario_id": str(uuid.uuid4()),
            "job_type": "schedule",
            "queue_name": QUEUE_OPTIMIZATION,
            "input_snapshot_json": {},
            "status": "queued",
            "attempts": 0,
            "max_attempts": 3,
            "worker_id": None,
            "error_message": None,
            "started_at": None,
            "finished_at": None,
            "updated_at": store["now"],
        }

        @contextmanager
        def _fake_conn(autocommit=False):
            yield _InMemoryConn(store)

        calls = 0

        def _exec_fn(job):
            nonlocal calls
            calls += 1
            return True, None

        orig = dict(os.environ)
        try:
            os.environ["EVENTS_BACKEND"] = "sns"
            os.environ["SNS_TOPIC_ARN"] = ""  # Forces ValueError inside publish_completion_event
            adapter.enqueue(QUEUE_OPTIMIZATION, job_id, {"job_id": job_id})

            with patch("shared.worker_runtime.get_conn", _fake_conn):
                poll_once(adapter, service_name="opt", queue_name=QUEUE_OPTIMIZATION, worker_id="w1", visibility_timeout_s=30, execute_fn=_exec_fn)

            # Terminal status MUST remain 'succeeded' despite publish failure!
            self.assertEqual(store["jobs"][job_id]["status"], "succeeded")
            self.assertEqual(calls, 1)
        finally:
            os.environ.clear()
            os.environ.update(orig)

    @mock_aws
    def test_exhausted_retries_and_dlq_reconciliation(self):
        sqs = boto3.client("sqs", region_name="us-east-1")
        dlq_url = sqs.create_queue(QueueName="opt-dlq")["QueueUrl"]
        dlq_arn = sqs.get_queue_attributes(QueueUrl=dlq_url, AttributeNames=["QueueArn"])["Attributes"]["QueueArn"]
        opt_q = sqs.create_queue(
            QueueName="opt-main",
            Attributes={"RedrivePolicy": json.dumps({"deadLetterTargetArn": dlq_arn, "maxReceiveCount": "2"})},
        )["QueueUrl"]
        adapter = SqsQueueAdapter(
            queue_urls={QUEUE_OPTIMIZATION: opt_q},
            dlq_urls={QUEUE_OPTIMIZATION: dlq_url},
            sqs_client=sqs,
            wait_time_s=0,
        )
        store = _make_store()
        job_id = str(uuid.uuid4())
        store["jobs"][job_id] = {
            "id": job_id,
            "scenario_id": str(uuid.uuid4()),
            "job_type": "schedule",
            "queue_name": QUEUE_OPTIMIZATION,
            "input_snapshot_json": {},
            "status": "queued",
            "attempts": 0,
            "max_attempts": 2,
            "worker_id": None,
            "error_message": None,
            "started_at": None,
            "finished_at": None,
            "updated_at": store["now"],
        }

        @contextmanager
        def _fake_conn(autocommit=False):
            yield _InMemoryConn(store)

        def _boom(_job):
            raise RuntimeError("solver crashed")

        orig = dict(os.environ)
        try:
            os.environ["EVENTS_BACKEND"] = "postgres"
            adapter.enqueue(QUEUE_OPTIMIZATION, job_id, {"job_id": job_id})
            with patch("shared.worker_runtime.get_conn", _fake_conn):
                poll_once(adapter, service_name="opt", queue_name=QUEUE_OPTIMIZATION, worker_id="w1", visibility_timeout_s=30, execute_fn=_boom)
                self.assertEqual(store["jobs"][job_id]["status"], "queued")

                # Wait past nack retry_delay_s=2 and simulate worker crash on final attempt
                time.sleep(2.2)
                msg2 = adapter.claim(QUEUE_OPTIMIZATION, "w2", visibility_timeout_s=1)
                self.assertIsNotNone(msg2)
                store["jobs"][job_id]["status"] = "running"
                store["jobs"][job_id]["attempts"] = 2
                time.sleep(1.1)
                # Next receive triggers SQS RedrivePolicy move to DLQ
                self.assertIsNone(adapter.claim(QUEUE_OPTIMIZATION, "w3", visibility_timeout_s=10))

                reconciled = reconcile_dlq_jobs(
                    adapter,
                    service_name="opt",
                    worker_id="w3",
                    queue_name=QUEUE_OPTIMIZATION,
                    dlq_url=dlq_url,
                )
                self.assertEqual(reconciled, 1)
                self.assertEqual(store["jobs"][job_id]["status"], "failed")
                self.assertIn("DLQ", store["jobs"][job_id]["error_message"])
        finally:
            os.environ.clear()
            os.environ.update(orig)

    def test_visibility_heartbeat_poll_error_resilience_and_analytics_health(self):
        store = _make_store()
        job_id = str(uuid.uuid4())
        store["jobs"][job_id] = {
            "id": job_id,
            "scenario_id": str(uuid.uuid4()),
            "job_type": "schedule",
            "queue_name": QUEUE_OPTIMIZATION,
            "input_snapshot_json": {},
            "status": "queued",
            "attempts": 0,
            "max_attempts": 3,
            "worker_id": None,
            "error_message": None,
            "started_at": None,
            "finished_at": None,
            "updated_at": store["now"],
        }

        @contextmanager
        def _fake_conn(autocommit=False):
            yield _InMemoryConn(store)

        class _FakeQueue:
            def __init__(self):
                self.extended = 0
                self.acked = False
                self.fail_next_claim = True

            def claim(self, q, wid, visibility_timeout_s=30):
                if self.fail_next_claim:
                    self.fail_next_claim = False
                    raise RuntimeError("transient SQS receive timeout")
                from shared.queue import QueueMessage
                return QueueMessage(id=job_id, queue_name=q, message_id=job_id, payload={"job_id": job_id}, attempts=1, max_attempts=3, receipt_handle="rh-1")

            def extend_visibility(self, rh, extra):
                self.extended += 1

            def ack(self, rh):
                self.acked = True

            def nack(self, rh, err, retry_delay_s=2):
                return "pending"

            def enqueue(self, q, mid, payload, max_attempts=3):
                return mid

            def stats(self):
                return {}

        fq = _FakeQueue()

        # Worker survives transient claim error
        worked, had_err = poll_once(fq, service_name="opt", queue_name=QUEUE_OPTIMIZATION, worker_id="w1", visibility_timeout_s=1, execute_fn=lambda _j: (True, None))
        self.assertFalse(worked)
        self.assertTrue(had_err)

        # Long task triggers visibility extension heartbeat
        def _slow_exec(_j):
            time.sleep(0.55)
            return True, None

        with patch("shared.worker_runtime.get_conn", _fake_conn):
            worked2, had_err2 = poll_once(fq, service_name="opt", queue_name=QUEUE_OPTIMIZATION, worker_id="w1", visibility_timeout_s=1, execute_fn=_slow_exec)
        self.assertTrue(worked2)
        self.assertFalse(had_err2)
        self.assertGreaterEqual(fq.extended, 1)
        self.assertTrue(fq.acked)

        # Analytics event poll survives transient error and health check returns 503 when consumer thread is dead
        worked_an, err_an = poll_one_event_with_status(_FakeQueue(), "analytics-test")
        self.assertFalse(worked_an)
        self.assertTrue(err_an)

        # Concurrent active delivery defers without recomputing or overwriting running status
        store_c = _make_store()
        jid_c = str(uuid.uuid4())
        store_c["jobs"][jid_c] = {
            "id": jid_c,
            "scenario_id": str(uuid.uuid4()),
            "job_type": "schedule",
            "queue_name": QUEUE_OPTIMIZATION,
            "input_snapshot_json": {},
            "status": "running",
            "attempts": 1,
            "max_attempts": 3,
            "worker_id": "worker-holder",
            "error_message": None,
            "started_at": store_c["now"],
            "finished_at": None,
            "updated_at": store_c["now"],
        }

        @contextmanager
        def _fake_conn_c(autocommit=False):
            yield _InMemoryConn(store_c)

        concurrent_calls = []

        class _ConcQueue(_FakeQueue):
            def __init__(self):
                super().__init__()
                self.fail_next_claim = False
                self.nacked = False

            def claim(self, q, wid, visibility_timeout_s=30):
                from shared.queue import QueueMessage
                return QueueMessage(id=jid_c, queue_name=q, message_id=jid_c, payload={"job_id": jid_c}, attempts=2, max_attempts=3, receipt_handle="rh-c")

            def nack(self, rh, err, retry_delay_s=2):
                self.nacked = True
                return "pending"

        cq = _ConcQueue()
        with patch("shared.worker_runtime.get_conn", _fake_conn_c):
            worked_c, err_c = poll_once(cq, service_name="opt", queue_name=QUEUE_OPTIMIZATION, worker_id="worker-other", visibility_timeout_s=30, execute_fn=lambda j: (concurrent_calls.append(j["id"]) or True, None))
        self.assertTrue(worked_c)
        self.assertFalse(err_c)
        self.assertEqual(concurrent_calls, [])
        self.assertTrue(cq.nacked)
        self.assertEqual(store_c["jobs"][jid_c]["status"], "running")
        self.assertEqual(store_c["jobs"][jid_c]["worker_id"], "worker-holder")

        with patch("services.analytics_service.events.get_conn", _fake_conn):
            code_dead, body_dead = compute_health_status(fq, consumer_alive=False, last_error="poll failed")
            self.assertEqual(code_dead, 503)
            self.assertEqual(body_dead["status"], "unhealthy")
            self.assertFalse(body_dead["consumer_alive"])

            code_ok, body_ok = compute_health_status(fq, consumer_alive=True, last_error=None)
            self.assertEqual(code_ok, 200)
            self.assertEqual(body_ok["status"], "ok")
            self.assertTrue(body_ok["consumer_alive"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
