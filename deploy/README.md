# AirportOps AWS Fargate Deployment Runbook (Template Only — Not Executed)

> **Status:** Local Docker Compose (`http://127.0.0.1:3000`) and local Docker Desktop Kubernetes (`k8s/`) verified. **No AWS infrastructure has been provisioned or tested in AWS.**

---

## 1. Target Cloud Architecture (No NAT Gateway)

- **VPC & Networking (No NAT Gateway):**
  - ALB and all 5 ECS Fargate tasks (`assignPublicIp=ENABLED`) run in **2 public subnets** with strict security-group ingress:
    - `sg-alb`: inbound HTTP `80` / HTTPS `443` restricted to **trusted demo IP CIDRs only** (`<TRUSTED_DEMO_CIDR>/32`, never `0.0.0.0/0` until authentication is implemented).
    - `sg-ecs-tasks`: inbound TCP `80`, `8001`, `8004` allowed **only from `sg-alb`**. Outbound HTTPS `443` / TCP `5432` (`sg-rds`).
  - Amazon RDS PostgreSQL 16 runs in **2 private subnets** (`PubliclyAccessible=false`) with `sg-rds` accepting TCP `5432` **only from `sg-ecs-tasks`**.
- **Core Managed Services (Required for ECS Mode):**
  - **SQS + SNS (Core Cloud Messaging):** `operations-api` enqueues jobs to SQS (`airportops-optimization`, `airportops-risk`), workers publish completion events to SNS (`airportops-events`), and SNS delivers raw JSON notifications to `airportops-analytics-events`, consumed by `analytics-service` (`QUEUE_BACKEND=sqs`).
  - **S3 (`DATA_BUCKET`, `REPORT_BUCKET`):** Private buckets with Block Public Access enabled. `DATA_BUCKET` stores required FPE & Mendeley CSVs plus alternate benchmarks under `datasets/`; `REPORT_BUCKET` stores exported JSON/CSV artifacts under `reports/`.
  - **CloudWatch Logs & Secrets Manager:** Centralized container logs (`/ecs/airportops/*`) and encrypted DB credentials.

---

## 2. Fargate Sizing & Service Quotas

| Task Family | vCPU (`cpu`) | Memory (`MiB`) | Desired Count |
| :--- | :--- | :--- | :--- |
| `airportops-frontend` | 0.25 (`256`) | 512 | 1 |
| `airportops-operations-api` | 0.25 (`256`) | 512 | 1 |
| `airportops-analytics-service` | 0.25 (`256`) | 512 | 1 |
| `airportops-optimization-worker` | 1.00 (`1024`) | 2048 | 1 |
| `airportops-risk-worker` | 1.00 (`1024`) | 2048 | 1 |
| **Total Steady Capacity** | **2.75 vCPU** | **5,120 MiB** | **5 tasks** |

- **Service Quotas:** Verify **Fargate On-Demand vCPU resource count** (`L-3032A538`) in AWS Service Quotas before launching (new/trial accounts often default to low vCPU caps). Request an increase to at least `6`–`10` vCPUs to accommodate rolling deployments (`2x` burst during task replacement).

---

## 3. Messaging: SQS Queues, DLQs, SNS Raw Delivery, & Resource Policy

Create **three** standard SQS queues, each paired with a Dead-Letter Queue (`RedrivePolicy`: `maxReceiveCount = 3`), plus **one** SNS topic:

1. **Optimization Queue & DLQ:**
   - Main queue: `airportops-optimization` (`OPT_QUEUE_URL`) -> RedrivePolicy `maxReceiveCount=3` -> `airportops-optimization-dlq` (`OPT_DLQ_URL`).
2. **Risk Simulation Queue & DLQ:**
   - Main queue: `airportops-risk` (`RISK_QUEUE_URL`) -> RedrivePolicy `maxReceiveCount=3` -> `airportops-risk-dlq` (`RISK_DLQ_URL`).
3. **Analytics Events Queue & DLQ:**
   - Main queue: `airportops-analytics-events` (`ANALYTICS_QUEUE_URL`) -> RedrivePolicy `maxReceiveCount=3` -> `airportops-analytics-events-dlq`.
4. **SNS Topic & Raw-Delivery Subscription:**
   - Topic: `airportops-events` (`SNS_TOPIC_ARN`).
   - Subscription: Protocol `sqs`, Endpoint `<ANALYTICS_QUEUE_ARN>`, Subscription attribute **`RawMessageDelivery=true`** (so SQS receives clean JSON `{"job_id": ...}` without double wrapping; `parse_event_body` handles both raw and SNS envelope formats defensively).
5. **Analytics SQS Queue Resource Policy (Least Privilege):**
   Attach a Queue Policy to `airportops-analytics-events` allowing **only** `<SNS_TOPIC_ARN>` to invoke `sqs:SendMessage`:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AllowOnlyAirportOpsEventsTopicSendMessage",
      "Effect": "Allow",
      "Principal": { "Service": "sns.amazonaws.com" },
      "Action": "sqs:SendMessage",
      "Resource": "arn:aws:sqs:<AWS_REGION>:<AWS_ACCOUNT_ID>:airportops-analytics-events",
      "Condition": {
        "ArnEquals": {
          "aws:SourceArn": "<SNS_TOPIC_ARN>"
        }
      }
    }
  ]
}
```

---

## 4. IAM Trust & Task Policies

Create `airportops-ecs-execution-role` and the 5 task roles (`airportops-frontend-task-role`, `airportops-operations-api-task-role`, `airportops-analytics-task-role`, `airportops-opt-worker-task-role`, `airportops-risk-worker-task-role`) with the ECS tasks trust policy below, then attach each role's matching inline/managed policy from `deploy/iam/*.json`:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": { "Service": "ecs-tasks.amazonaws.com" },
      "Action": "sts:AssumeRole"
    }
  ]
}
```

- **Execution Role (`deploy/iam/ecs-execution-role-policy.json`):** ECR image pull, CloudWatch Logs (`logs:CreateLogStream`, `logs:PutLogEvents`), and `secretsmanager:GetSecretValue` on `<DB_SECRET_ARN>`.
- **Worker Roles:** Least-privilege SQS access on their assigned main queue + DLQ (`ReceiveMessage`, `DeleteMessage`, `ChangeMessageVisibility`, `GetQueueAttributes`) and `sns:Publish` on `<SNS_TOPIC_ARN>`.

---

## 5. Private RDS PostgreSQL, Secrets Manager, & CloudWatch Log Groups

- **Secrets Manager (`<DB_SECRET_ARN>`):** Must be stored as JSON with exact keys **`username`** and **`password`** so ECS secret injection (`<DB_SECRET_ARN>:username::` and `<DB_SECRET_ARN>:password::`) maps cleanly to `DB_USER` and `DB_PASSWORD`:

```json
{
  "username": "airportops",
  "password": "<STRONG_RANDOM_PASSWORD>"
}
```

- **Private RDS PostgreSQL 16:**
  - Single-AZ `db.t4g.micro`, `20 GB gp3`, `StorageEncrypted=true`, `PubliclyAccessible=false`, deployed inside the 2 private subnets with `sg-rds`.
  - **Initial database name:** `airportops` (matches `DB_NAME=airportops` and `DB_SSLMODE=require` in all 4 Python ECS task definitions).
- **CloudWatch Log Groups:** Create before starting ECS services, and set log retention to **`7` or `14` days** to avoid unbounded log storage charges:
  - `/ecs/airportops/frontend`
  - `/ecs/airportops/operations-api`
  - `/ecs/airportops/analytics-service`
  - `/ecs/airportops/optimization-worker`
  - `/ecs/airportops/risk-worker`

---

## 6. ALB Target Groups (IP Mode) & Security Restriction

Because ECS Fargate uses `networkMode: awsvpc`, **all ALB target groups must use `--target-type ip`** (not `instance`):

| ALB Listener Rule | Target Group Port | Target Type | Health Check Path |
| :--- | :--- | :--- | :--- |
| `/api/operations/*` | `8001` | `ip` | `/health` |
| `/api/analytics/*` | `8004` | `ip` | `/health` |
| Default (`/*`) | `80` (`frontend`) | `ip` | `/healthz` |

- Note: `analytics-service` `/health` returns **HTTP `503`** if PostgreSQL is unreachable **or** its SQS background event consumer thread dies, so ALB/ECS replace unhealthy instances automatically.
- Restrict `sg-alb` inbound rules (`80` / `443`) to **trusted demo IP CIDRs only** (`<TRUSTED_DEMO_CIDR>/32`) until authentication is implemented.

---

## 7. Required Task-Definition Placeholder Substitutions

Replace every placeholder token across `deploy/taskdefs/*.json` (and `deploy/iam/*.json`) before registering task definitions:

| Placeholder | Description | Used In |
| :--- | :--- | :--- |
| `<AWS_ACCOUNT_ID>` | 12-digit AWS account ID | All 5 taskdefs & IAM policies |
| `<AWS_REGION>` | Target AWS region (e.g. `us-east-1`) | All 5 taskdefs & IAM policies |
| `<IMAGE_TAG>` | Explicit versioned ECR image tag (e.g. `v1`, never `latest`) | All 5 taskdefs |
| `<RDS_ENDPOINT>` | Private RDS writer endpoint hostname | `operations-api`, `analytics-service`, both workers |
| `<DB_SECRET_ARN>` | ARN of Secrets Manager JSON secret (`username`, `password`) | `operations-api`, `analytics-service`, both workers, `ecs-execution-role` |
| `<DATA_BUCKET>` | Private S3 bucket containing `datasets/...` CSVs | `operations-api`, `analytics-service`, their IAM policies |
| `<REPORT_BUCKET>` | Private S3 bucket storing `reports/...` exports | `analytics-service`, `analytics-service-policy.json` |
| `<OPT_QUEUE_URL>` | HTTPS URL of `airportops-optimization` SQS queue | `operations-api`, `optimization-worker` |
| `<OPT_DLQ_URL>` | HTTPS URL of `airportops-optimization-dlq` SQS queue | `optimization-worker` |
| `<RISK_QUEUE_URL>` | HTTPS URL of `airportops-risk` SQS queue | `operations-api`, `risk-worker` |
| `<RISK_DLQ_URL>` | HTTPS URL of `airportops-risk-dlq` SQS queue | `risk-worker` |
| `<ANALYTICS_QUEUE_URL>` | HTTPS URL of `airportops-analytics-events` SQS queue | `analytics-service` |
| `<SNS_TOPIC_ARN>` | ARN of `airportops-events` SNS topic | `optimization-worker`, `risk-worker`, worker IAM policies |

---

## 8. Ordered Deployment Steps

1. **Billing / Budget Alert:** Set a monthly AWS Budgets alert (for example `\$25 USD`) notifying at 50% and 80%.
2. **Build & Push Versioned Images (`linux/amd64`):** Run dry-run first, then `-Execute` after explicit approval:
   - `.\deploy\build-and-push-ecr.ps1 -AwsAccountId <AWS_ACCOUNT_ID> -AwsRegion us-east-1 -ImageTag v1`
   - Pass `-Execute` when approved (verifies STS account, creates missing repos with `Project=AirportOps`, builds `--platform linux/amd64`, pushes `:v1`, verifies all 5 tags via `describe-images`).
3. **Upload Curated Datasets to S3:** Create private S3 buckets (`<DATA_BUCKET>`, `<REPORT_BUCKET>` with Block Public Access), dry-run upload, then `-Execute` when approved:
   - `.\deploy\upload-datasets-s3.ps1 -DataBucket <DATA_BUCKET> -DataPrefix datasets -AwsRegion us-east-1`
   - Uploads required `FPE.csv` and Mendeley 20-stand CSV plus valid alternate benchmarks (`FE.csv`, `FU.csv`, `PE.csv`, `PPU.csv`, `PU.csv`), excluding archives/models/scripts.
4. **VPC, Security Groups, & CloudWatch Log Groups:** Create VPC, 2 public subnets, 2 private subnets, `sg-alb` (trusted demo IP CIDR only), `sg-ecs-tasks`, `sg-rds`, and the 5 `/ecs/airportops/*` CloudWatch log groups with retention.
5. **Secrets Manager & Private RDS:** Create `<DB_SECRET_ARN>` (`username`/`password`) and single-AZ private PostgreSQL 16 RDS with initial database `airportops`.
6. **SQS, DLQs, SNS Topic, Raw Subscription, & Queue Policy:** Provision all 3 queue+DLQ pairs (`maxReceiveCount=3`), `airportops-events` SNS topic, raw SQS subscription, and SNS-only queue resource policy.
7. **IAM Roles & ECS Cluster:** Create execution role + 5 task roles using the `ecs-tasks.amazonaws.com` trust policy and `deploy/iam/*.json`.
8. **ALB & IP Target Groups:** Create ALB, `ip`-type target groups (`/api/operations/*`, `/api/analytics/*`, `/*`), and listener path rules.
9. **Register Task Definitions & Start Fargate Services:** Substitute all placeholders cleanly, register the 5 task definitions (`deploy/taskdefs/*.json`), and start 5 Fargate services (`desiredCount=1`, `assignPublicIp=ENABLED` in public subnets).
10. **Verify End-to-End:** Open ALB URL from the allowed demo IP, verify `/health`, run `run-all` on `Airport Operations Demo`, confirm alerts arrive in `Reports`, and export JSON/CSV to verify `<REPORT_BUCKET>`.

---

## 9. Exact Cleanup Order (`teardown.ps1` Behavior Note)

> **Important:** `deploy/teardown.ps1` **only queries and prints** ARNs tagged `Project=AirportOps` (`resourcegroupstaggingapi get-resources`) — **it does NOT delete any AWS resources**, even with `-Execute`.

Perform deletion manually (or scripted with explicit approval) in **exact reverse dependency order** to avoid orphaned ENIs, blocked subnets, or ongoing billing:

1. Run `.\deploy\teardown.ps1 -AwsRegion us-east-1` to inventory tagged resources.
2. **ECS Services (`desiredCount=0`, then `delete-service`)** for all 5 services -> wait for ENIs to detach.
3. **ECS Cluster (`delete-cluster`)** -> wait clean.
4. **ALB, Listeners, and Target Groups** (`delete-listener`, `delete-load-balancer`, `delete-target-group`).
5. **RDS Instance** (`delete-db-instance --skip-final-snapshot` for ephemeral demo) and **DB Subnet Group** -> wait until instance is deleted so `sg-rds`/private subnets release.
6. **SNS Subscription & Topic**, then **SQS Main Queues & DLQs**.
7. **Secrets Manager Secret** (`delete-secret --force-delete-without-recovery` for ephemeral demo).
8. **S3 Buckets** (`aws s3 rm --recursive` on `<DATA_BUCKET>` and `<REPORT_BUCKET>`, then `delete-bucket`) and **ECR Repositories** (`delete-repository --force`).
9. **CloudWatch Log Groups** (`/ecs/airportops/*`), **IAM Roles / Policies**, **Security Groups** (`sg-rds` -> `sg-ecs-tasks` -> `sg-alb`), **Subnets / Route Tables / IGW**, and finally **VPC**.
