# AirportOps

**Cloud-Based Intelligent Airport Ground Operations and Disruption Risk Analysis**

AirportOps is a local-first decision-support prototype for ground-operations coordinators. It schedules nonpreemptive aircraft ground-handling tasks under provider-specific equipment pools, discovers resource bottlenecks, compares pre-start disruption recovery plans, and estimates delay risk via seeded Monte Carlo simulation.

> **Scope notice:** Optimization uses constraint programming (Google OR-Tools CP-SAT) and deterministic priority scheduling — not machine learning. Outputs are planning recommendations over benchmark instances, not live airport telemetry or authorization to modify official flight schedules.

## Architecture

The local stack runs six containers via Docker Compose (`docker-compose.yml`):

1. **PostgreSQL (`postgres:16-alpine`)**: Core relational/JSONB store (`scenarios`, `turnarounds`, `operations`, `disruptions`, `jobs`, `results`, `alerts`, `queue_messages`).
2. **Operations API (`services/operations_api`, FastAPI, port `8001`)**: Validates and imports CSV scenarios, exposes turnarounds/tasks/stands, manages what-if resource configs and disruptions, and submits jobs with immutable JSONB input snapshots to typed queues.
3. **Optimization Worker (`services/optimization_worker`, Python)**: Polls only the `optimization` queue; executes `schedule` (Greedy + OR-Tools CP-SAT with independent validation and greedy fallback), `bottleneck` (35-pool sensitivity sweep), and `recovery` (pre-start fuel shortage, longer task, delayed arrival) jobs.
4. **Risk Simulation Worker (`services/risk_worker`, Python)**: Polls only the `risk` queue; runs seeded greedy Monte Carlo simulations with independent schedule validation and reports valid/failed run counts and uncertainty deltas.
5. **Analytics & Notification Service (`services/analytics_service`, FastAPI, port `8004`)**: Consumes completion events from `analytics_events`, persists deduplicated alerts, computes live KPI overviews and job comparisons, summarizes the separate historical Mendeley dataset (CSV-only, no pickle/ML), and exports JSON/CSV reports.
6. **Frontend (`frontend`, React + TypeScript + Vite served by Nginx, port `3000`)**: Seven-screen control-centre UI proxying `/api/operations/*` and `/api/analytics/*` over same-origin Nginx without hardcoded localhost URLs.

## Datasets & Attribution

Raw datasets live under `data/raw/` (excluded from Git):

- **Primary scheduling benchmark:** [airport_ground_handling_dataset](https://github.com/spadrona/airport_ground_handling_dataset) (Apache-2.0) — 10 constructed instances of 65 arrivals across 5 service providers. `FPE.csv` contains 592 tasks, 65 turnarounds, 657 precedence edges, and 65 stands.
- **Secondary historical context:** [JATM 20-Stand Provisional Dataset](https://data.mendeley.com/datasets/k627wh2ydg/1) (CC BY 4.0) — `final_model_ready_turnarounds_PROVISIONAL_20_STANDS.csv` (7,122 turnaround records across 20 stands). Used strictly for separate descriptive statistics; never merged with `FPE.csv` and no `.pkl` files are loaded.

## Local Setup & Verification

### 1. Run the pure Python engine & tests

```powershell
python -m venv .venv
.venv\Scripts\pip install -r requirements-engine.txt
.venv\Scripts\python tests\test_engine.py
.venv\Scripts\python run_m1.py --cpsat-time 15 --risk-runs 500 --seed 42
```

### 2. Run the full 6-container application stack

```powershell
docker compose up --build -d
```

- Web dashboard: `http://127.0.0.1:3000`
- Operations API health: `http://127.0.0.1:8001/health`
- Analytics API health: `http://127.0.0.1:8004/health`

### 3. Run end-to-end backend tests

```powershell
.venv\Scripts\python tests\test_m2_e2e.py
```

## Current Status & Known Limitations

- **Completed locally:** Pure Python engine + checker (`24/24` tests), 4 backend microservices + PostgreSQL, and React/Nginx frontend (`http://127.0.0.1:3000`).
- **Pending / excluded:** Mid-operation frozen-task recovery is pending; travel-time exponential uncertainty and vehicle refilling/routing are excluded from the pooled-resource model; resource pool capacities are configurable benchmark assumptions (`[3, 2, 2, 2, 1, 1, 2]` default per provider); local Kubernetes manifests and AWS deployment (Milestone 4) are not yet started.
