# AirportOps

**Cloud-Based Intelligent Airport Ground Operations and Disruption Risk Analysis**

AirportOps is a full-stack airport ground operations decision-support application that combines constraint optimization, operational simulation, and cloud-native microservices.

## Features

- Interactive airport operations centre
- Aircraft turnaround timelines and task dependencies
- Stand occupancy and equipment utilization
- Greedy and CP-SAT schedule optimization
- Equipment bottleneck and sensitivity analysis
- Equipment breakdown and late-arrival simulations
- Weather disruption and stand-capacity analysis
- Monte Carlo delay-risk estimation
- Performance insights and benchmarking
- CSV and JSON report generation

## Technology Stack

| Layer | Technologies |
|---|---|
| Frontend | React, TypeScript, Vite, Nginx |
| Backend | Python, FastAPI, Uvicorn |
| Optimization | Google OR-Tools CP-SAT, Greedy Scheduling |
| Simulation | NumPy, Monte Carlo |
| Database | PostgreSQL 16 |
| Containers | Docker, Docker Compose |
| Orchestration | Kubernetes, ECS, EKS |
| Cloud Platform | Amazon Web Services |

## Architecture

AirportOps consists of five independently containerized application services.

| Microservice | Responsibility |
|---|---|
| Frontend | Interactive operational dashboard |
| Operations API | Scenario management, simulation sessions, weather analysis and job submission |
| Analytics Service | Performance metrics, alerts and report generation |
| Optimization Worker | Scheduling, equipment analysis and disruption recovery |
| Risk Worker | Monte Carlo delay-risk simulation |

PostgreSQL runs as an additional supporting container in the local environment.

## AWS Deployment

The application was deployed using a hybrid container orchestration architecture.

- Amazon ECS Fargate: Frontend, Operations API and Analytics Service.
- Amazon EKS: Optimization Worker and Risk Worker.
- Amazon EC2: Kubernetes worker node infrastructure.
- Amazon ECR: Container image registry.
- Application Load Balancer: HTTP request routing.
- Amazon SQS: Asynchronous job queues.
- Amazon SNS: Completion event notifications.
- Amazon RDS: PostgreSQL database.
- Amazon S3: Dataset and report storage.
- AWS IAM: Resource access and service permissions.
- AWS Secrets Manager: Database credential management.
- Amazon CloudWatch: Logging and infrastructure monitoring.
- Amazon VPC: Network isolation and connectivity.

The deployment was initially implemented using ECS and subsequently extended to EKS for computational workers.

The cloud deployment was demonstrated academically. Permanent public hosting is not maintained.

## Optimization and Simulation

Aircraft ground-handling operations are modeled using task precedence graphs and shared resource constraints.

A greedy scheduler constructs a feasible initial schedule. OR-Tools CP-SAT searches for improved task timings while respecting arrival times, service durations, dependencies and equipment capacities.

The optimization objective is to minimize combined aircraft push-back lateness.

Monte Carlo simulation evaluates delay probabilities under randomized arrival and service-duration conditions.

An independent constraint checker validates generated schedules.

## Dataset

Primary benchmark dataset:

https://github.com/spadrona/airport_ground_handling_dataset

The demonstration scenario contains:

- 65 aircraft turnarounds
- 65 parking stands
- 592 ground servicing operations
- 657 task dependencies
- 5 ground-service providers
- 35 equipment pools

The demonstration uses adjusted departure targets and equipment capacities while retaining the benchmark task durations and dependencies.

AirportOps uses benchmark-based simulation rather than live airport telemetry.

## Local Installation

Prerequisites:

- Git
- Docker Desktop
- Docker Compose

Clone the repository and prepare the primary benchmark dataset at:

    data/raw/ground-handling/airport_ground_handling_dataset-main/files/FPE.csv

Raw datasets are not included in this repository.

Start the application:

    docker compose up -d --build

Check the running services:

    docker compose ps

Open the application:

http://127.0.0.1:3000

Stop the application without deleting database volumes:

    docker compose stop

## Repository Structure

    frontend/       React and TypeScript dashboard
    engine/         Optimization and simulation algorithms
    services/       Backend APIs and computational workers
    shared/         Database, messaging and storage integrations
    deploy/         AWS deployment scripts and templates
    k8s/            Kubernetes manifests
    tests/          Automated tests
    scripts/        Supporting benchmark utilities

## Testing

The repository includes scheduling, weather simulation, KPI, AWS adapter, deployment configuration and integration tests.

After installing the required Python dependencies:

    python -m unittest tests.test_engine -v
    python -m unittest tests.test_weather_and_kpi -v
    python -m unittest tests.test_deploy_config -v
    python -m unittest tests.test_aws_adapters -v

## Deployment Configuration

Reusable AWS deployment templates are available in deploy/.

Local Kubernetes manifests are available in k8s/.

Some cloud templates reflect the original ECS deployment. The final hybrid ECS/EKS deployment requires account-specific configuration and worker deployment manifests.

Credentials, resolved cloud resource identifiers, generated reports and development artifacts are excluded from version control.

## Limitations

- Airport operations are benchmark-based simulations.
- Optimization uses constraint programming rather than a trained machine-learning model.
- Delay probabilities depend on modeled uncertainty assumptions.
- Weather simulation uses simplified operational assumptions.
- Live airport integration and production authentication are future extensions.
