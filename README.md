# AirportOps

**Airport Ground Operations & Disruption Decision-Support Application**

AirportOps schedules nonpreemptive aircraft ground-handling steps across parking stands and five independent service providers, checks where extra equipment reduces delays most, tests disruption scenarios, and estimates delay risk across 500 randomized trials.

> **Status:** Local Docker Compose application running at `http://127.0.0.1:3000`. Kubernetes (`k8s/`) and AWS Fargate (`deploy/`) assets are validated templates/manifests — **AWS is NOT deployed** and no cloud resources exist.

## Architecture

Six Docker Compose services (`docker-compose.yml`):

1. **PostgreSQL (`postgres:16-alpine`)**: Relational + JSONB persistence (`scenarios`, `turnarounds`, `operations`, `disruptions`, `jobs`, `results`, `alerts`, `queue_messages`), serialized via advisory-locked bootstrap (`shared/db.py`).
2. **Operations API (`services/operations_api`, port `8001`)**: Idempotently loads **Airport Operations Demo** (`FPE.csv`), enforces valid pool capacities (HTTP `422` on impossible zero-vehicle configurations), submits immutable job snapshots, and provides `POST /api/operations/scenarios/{id}/run-all`.
3. **Optimization Worker (`services/optimization_worker`)**: Consumes optimization tasks (Greedy + OR-Tools CP-SAT schedule optimization, 35-pool bottleneck sweep, and disruption replanning) with structured JSON stdout logging and heartbeat lease extension.
4. **Risk Simulation Worker (`services/risk_worker`)**: Runs 500-trial seeded arrival/duration simulations and ranks aircraft by expected extra late minutes.
5. **Analytics & Notification Service (`services/analytics_service`, port `8004`)**: Consumes job events, writes plain-language alerts, exposes read-only KPIs and separate Mendeley 20-stand turnaround statistics, and streams JSON/CSV exports.
6. **Frontend (`frontend`, port `3000`)**: React + TypeScript + Public Sans wayfinding interface (`Overview`, `Aircraft`, `Planner`, `Reports`, `How this works`) served over Nginx (`NGINX_MODE=compose|ecs`).

## Local Commands & Verification

```powershell
# Start full local stack
docker compose up --build -d

# Run pure Python, deploy config, and offline AWS moto tests
.venv\Scripts\python tests\test_engine.py
.venv\Scripts\python tests\test_deploy_config.py
.venv\Scripts\python tests\test_aws_adapters.py

# Run end-to-end backend suite against running Compose stack
.venv\Scripts\python tests\test_m2_e2e.py

# Run 5-repeat benchmark across default, tight, loose, shortage profiles + generate REPORT_NOTES.md
.venv\Scripts\python run_m1.py --repeat 5 --cpsat-time 15 --risk-runs 500 --seed 42
.venv\Scripts\python scripts\generate_report_notes.py
```

- Web UI: `http://127.0.0.1:3000`
- Health endpoints: `http://127.0.0.1:3000/health`, `http://127.0.0.1:8001/health`, `http://127.0.0.1:8004/health`
- Cloud runbook (unexecuted): [deploy/README.md](deploy/README.md) · Kubernetes notes: [k8s/README.md](k8s/README.md)
