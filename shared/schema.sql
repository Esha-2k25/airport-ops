-- AirportOps PostgreSQL Schema (Milestone 2)
-- Six core tables + alerts + local SQS-compatible queue table.

CREATE TABLE IF NOT EXISTS scenarios (
    id UUID PRIMARY KEY,
    name TEXT NOT NULL,
    source_filename TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    config_json JSONB NOT NULL,
    metadata_json JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (name, version)
);

CREATE TABLE IF NOT EXISTS turnarounds (
    id SERIAL PRIMARY KEY,
    scenario_id UUID NOT NULL REFERENCES scenarios(id) ON DELETE CASCADE,
    turnaround_id INTEGER NOT NULL,
    stand_id INTEGER NOT NULL,
    sibt INTEGER NOT NULL,
    sobt INTEGER NOT NULL,
    pushback_op_id INTEGER NOT NULL,
    cp_pushback_start INTEGER NOT NULL,
    UNIQUE (scenario_id, turnaround_id)
);

CREATE TABLE IF NOT EXISTS operations (
    id SERIAL PRIMARY KEY,
    scenario_id UUID NOT NULL REFERENCES scenarios(id) ON DELETE CASCADE,
    op_id INTEGER NOT NULL,
    turnaround_id INTEGER NOT NULL,
    operation_name TEXT NOT NULL,
    duration INTEGER NOT NULL,
    successors_json JSONB NOT NULL,
    resource_type INTEGER NOT NULL,
    sp INTEGER NOT NULL,
    required_units INTEGER NOT NULL,
    consumption DOUBLE PRECISION NOT NULL,
    sibt INTEGER NOT NULL,
    sobt INTEGER NOT NULL,
    stand_id INTEGER NOT NULL,
    is_pushback BOOLEAN NOT NULL DEFAULT FALSE,
    UNIQUE (scenario_id, op_id)
);

CREATE TABLE IF NOT EXISTS disruptions (
    id UUID PRIMARY KEY,
    scenario_id UUID NOT NULL REFERENCES scenarios(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    disruption_type TEXT NOT NULL,
    parameters_json JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS jobs (
    id UUID PRIMARY KEY,
    scenario_id UUID NOT NULL REFERENCES scenarios(id) ON DELETE CASCADE,
    job_type TEXT NOT NULL,
    queue_name TEXT NOT NULL,
    input_snapshot_json JSONB NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    worker_id TEXT,
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_jobs_scenario_created ON jobs (scenario_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs (status);

CREATE TABLE IF NOT EXISTS results (
    id UUID PRIMARY KEY,
    job_id UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    method TEXT NOT NULL,
    batch_key TEXT NOT NULL DEFAULT 'main',
    solver_status TEXT NOT NULL,
    selected_algorithm TEXT,
    runtime_s DOUBLE PRECISION NOT NULL,
    validation_passed BOOLEAN NOT NULL,
    intervals_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    metrics_json JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (job_id, method, batch_key)
);

CREATE TABLE IF NOT EXISTS alerts (
    id UUID PRIMARY KEY,
    job_id UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    scenario_id UUID NOT NULL REFERENCES scenarios(id) ON DELETE CASCADE,
    dedup_key TEXT NOT NULL UNIQUE,
    severity TEXT NOT NULL,
    alert_type TEXT NOT NULL,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    acknowledged BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_alerts_scenario_created ON alerts (scenario_id, created_at DESC);

CREATE TABLE IF NOT EXISTS queue_messages (
    id UUID PRIMARY KEY,
    queue_name TEXT NOT NULL,
    message_id TEXT NOT NULL,
    payload_json JSONB NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    receipt_handle TEXT,
    claimed_by TEXT,
    visible_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (queue_name, message_id)
);

CREATE INDEX IF NOT EXISTS idx_queue_poll ON queue_messages (queue_name, status, visible_at);

-- Additive Milestone 4 / Redesign extensions (idempotent against existing RDS)
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS fingerprint TEXT;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS progress_json JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS session_id UUID;

CREATE INDEX IF NOT EXISTS idx_jobs_fingerprint_succeeded
    ON jobs (scenario_id, job_type, fingerprint, created_at DESC)
    WHERE status = 'succeeded';

CREATE TABLE IF NOT EXISTS sim_sessions (
    id UUID PRIMARY KEY,
    name TEXT NOT NULL DEFAULT 'Normal Operations',
    scenario_id UUID NOT NULL REFERENCES scenarios(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL DEFAULT 1,
    applied_job_id UUID,
    applied_method TEXT,
    applied_label TEXT,
    applied_config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    clock_anchor_sim_min DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    clock_anchor_wall TIMESTAMPTZ,
    clock_rate DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    clock_state TEXT NOT NULL DEFAULT 'paused',
    weather_policy_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    stand_config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS session_events (
    id UUID PRIMARY KEY,
    session_id UUID NOT NULL REFERENCES sim_sessions(id) ON DELETE CASCADE,
    dedup_key TEXT NOT NULL,
    sim_time DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    event_type TEXT NOT NULL,
    title TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (session_id, dedup_key)
);

CREATE INDEX IF NOT EXISTS idx_session_events_session_created
    ON session_events (session_id, created_at DESC);
