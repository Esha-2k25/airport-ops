# AirportOps

**Airport Ground Operations Decision-Support & Disruption Risk Analysis**

AirportOps is a local-first decision-support application for airport ground-operations coordinators. It automatically loads a ready-to-use benchmark scenario (**Airport Operations Demo**), schedules nonpreemptive aircraft ground-handling tasks across shared provider equipment pools, identifies vehicle and crew bottlenecks, evaluates pre-start disruption recovery options, and quantifies delay risk via seeded Monte Carlo simulation.

> **Scope notice:** Optimization uses mathematical constraint programming (Google OR-Tools CP-SAT) and deterministic priority rules — not machine learning. Outputs are planning recommendations over benchmark instances, not live airport telemetry or authorization to modify official flight schedules.

## Architecture

The local stack runs six containers via Docker Compose (`docker-compose.yml`):

1. **PostgreSQL (`postgres:16-alpine`)**: Core relational/JSONB store (`scenarios`, `turnarounds`, `operations`, `disruptions`, `jobs`, `results`, `alerts`, `queue_messages`).
2. **Operations API (`services/operations_api`, FastAPI, port `8001`)**: Idempotently initializes `Airport Operations Demo` (`FPE.csv`) on startup, validates/imports CSV scenarios, exposes turnarounds/tasks/stands, records disruptions, and submits jobs with immutable JSONB input snapshots to typed queues.
3. **Optimization Worker (`services/optimization_worker`, Python)**: Polls the `optimization` queue; executes `schedule` (Greedy + OR-Tools CP-SAT with independent checker validation and greedy fallback), `bottleneck` (35-pool sensitivity sweep), and `recovery` (pre-start fuel shortage, longer task, delayed arrival) jobs.
4. **Risk Simulation Worker (`services/risk_worker`, Python)**: Polls the `risk` queue; runs seeded Monte Carlo greedy simulations (`500` runs by default, seed `42`) with independent schedule validation and reports valid/failed runs and uncertainty deltas.
5. **Analytics & Notification Service (`services/analytics_service`, FastAPI, port `8004`)**: Consumes completion events from `analytics_events`, persists deduplicated alerts, serves live scenario KPI overviews and job comparisons, summarizes the separate Mendeley historical dataset (CSV-only, no pickle/ML), and exports JSON/CSV reports.
6. **Frontend (`frontend`, React + TypeScript + Vite served by Nginx, port `3000`)**: Light-mode 9-section decision-support interface proxying `/api/operations/*` and `/api/analytics/*` over same-origin Nginx without hardcoded backend URLs.

## Simplified User Experience & Defaults

- **Zero-setup landing:** Opens directly on **Airport Operations Demo** (`FPE.csv`, `65` aircraft, `592` ground tasks, `65` stands, `5` providers, normal equipment capacities, `0` target buffer). Refreshing or restarting never duplicates the demo scenario and preserves existing research scenarios (`FPE-E2E`).
- **One-click plain-language workflows:** Primary buttons run **Generate Best Schedule** (greedy baseline + 15s CP-SAT), **Check Equipment Shortages** (35-pool sensitivity sweep), **Calculate Revised Schedule** (2-step disruption recovery), and **Analyse Delay Risks** (500 runs, medium variability, seed `42`).
- **Progressive disclosure:** Advanced parameters (solver time limit, target buffer, custom capacity matrix, distribution multipliers/seeds, raw job IDs/worker queues, scenario switcher, CSV import/upload) remain available inside expandable disclosures and **Data & Settings**.

## Datasets & Attribution

Raw datasets live under `data/raw/` (excluded from Git):

- **Primary scheduling benchmark:** [airport_ground_handling_dataset](https://github.com/spadrona/airport_ground_handling_dataset) (Apache-2.0) — 10 constructed instances of 65 arrivals across 5 service providers. `FPE.csv` contains 592 tasks, 65 turnarounds, 657 precedence edges, and 65 stands.
- **Secondary historical context:** [JATM 20-Stand Provisional Dataset](https://data.mendeley.com/datasets/k627wh2ydg/1) (CC BY 4.0) — `final_model_ready_turnarounds_PROVISIONAL_20_STANDS.csv` (7,122 turnaround records across 20 stands). Used strictly for separate descriptive statistics; never merged with `FPE.csv` and no `.pkl` files are loaded.

## Local Setup & Verification

### 1. Run the pure Python engine & unit tests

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

## 5-Minute Live Demonstration Walkthrough

1. **Airport Overview (`0:00–1:00`):** Open `http://127.0.0.1:3000`. Show that **Airport Operations Demo** (`65` aircraft, `592` servicing tasks, `65` stands) loads automatically with zero setup, highlight the `23 / 65` impossible target lower bound (`390 min`), and click **Generate best schedule** (or open precomputed results).
2. **Aircraft & Ground Services (`1:00–1:45`):** Open **Aircraft & Ground Services**, point out the illustrative parallel servicing diagram, search `Aircraft 01`, and show task durations, prerequisites, provider codes, and scheduled intervals.
3. **Schedule Planning (`1:45–2:45`):** Open **Schedule Planning**, compare conventional scheduling delay vs CP-SAT optimized delay (total minutes saved and independent validation pass), focus on a single aircraft on the Gantt timeline, and click a bar to inspect task timing.
4. **Equipment Management (`2:45–3:30`):** Open **Equipment Management**, run or inspect **Check Equipment Shortages** showing which provider pool reduces delay most (e.g., `+1` Catering unit for Provider 4) alongside pools that yield `0 min` improvement, and expand the configurable equipment assumptions matrix.
5. **Disruptions & Risk (`3:30–4:30`):** Open **Handle Disruptions**, run a `Provider 2` fuel shortage (`1` remaining vehicle) to compare before/after recovery impact, then show `0` remaining vehicles reporting an explicit feasibility error. Switch to **Delay Risk Analysis** to inspect the `500/500` simulation risk ranking and nominal vs uncertainty delay chart.
6. **Historical Data, Reports & Data Settings (`4:30–5:00`):** Briefly show **Historical Data** (`7,122` separate Mendeley records), **Reports & Activity** (JSON/CSV export + alert acknowledgment), and **Data & Settings** (scenario isolation including `FPE-E2E` research scenarios + CSV import).

## Current Status & Known Limitations

- **Completed locally:** Pure Python engine + checker (`24/24` tests), 4 backend microservices + PostgreSQL, simplified light-mode React/Nginx frontend (`http://127.0.0.1:3000`).
- **Pending / excluded:** Mid-operation frozen-task recovery is pending; travel-time exponential uncertainty and vehicle refilling/routing are excluded from the pooled-resource model; resource pool capacities are configurable benchmark assumptions (`[3, 2, 2, 2, 1, 1, 2]` default per provider); local Kubernetes manifests and AWS deployment (Milestone 4) are not yet started.
