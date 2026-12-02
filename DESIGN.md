# System Design

## Application Architecture

AirportOps contains five independently containerized application components:

- Frontend
- Operations API
- Analytics Service
- Optimization Worker
- Risk Worker

## Local Environment

Docker Compose runs the five application services and PostgreSQL.

Local background processing uses a PostgreSQL-backed queue adapter.
The application uses local dataset and report storage.

Local Kubernetes manifests provide an additional orchestration environment.

## AWS Environment

The final cloud deployment uses:

- ECS Fargate for the frontend and two APIs.
- EKS on EC2 for optimization and risk workers.
- ECR for versioned container images.
- Application Load Balancer for HTTP routing.
- SQS for asynchronous jobs.
- SNS for completion events.
- RDS PostgreSQL for persistent application state.
- S3 for datasets and report exports.
- IAM and EKS Pod Identity for AWS permissions.
- Secrets Manager for database credentials.
- CloudWatch for ECS logs and infrastructure monitoring.

## Job Lifecycle

1. The Operations API validates a request.
2. Job parameters and an immutable snapshot are stored in PostgreSQL.
3. A message is sent to the appropriate job queue.
4. A computational worker processes and validates the result.
5. Results are persisted in PostgreSQL.
6. A completion event is published for analytics processing.
7. The frontend retrieves completed results through the APIs.

Weather simulation is executed directly by the Operations API.

## Deployment Security

AWS credentials and database passwords must not be committed.

Use environment configuration, IAM roles, Pod Identity and managed secrets.

Account-specific AWS resource identifiers must be configured separately
from reusable deployment templates.

The academic demonstration is not a production-hardened airport system.
