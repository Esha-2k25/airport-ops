# Kubernetes Deployment Notes (`k8s/`)

Manifests in this directory deploy the 6 AirportOps components (`postgres`, `operations-api`, `analytics-service`, `optimization-worker`, `risk-worker`, `frontend`) into namespace `airportops`.

## Pre-requisites
- Docker Desktop Kubernetes enabled (`docker-desktop` context) or another local cluster (`kind` / `minikube`).
- Local images built via `docker compose build` (`imagePullPolicy: IfNotPresent`).
- Replace placeholder password in `k8s/02-secret.example.yaml` before applying.

## Apply & Verify
```powershell
kubectl apply -f k8s/00-namespace.yaml
kubectl apply -f k8s/01-configmap.yaml
kubectl apply -f k8s/02-secret.example.yaml
kubectl apply -f k8s/
kubectl -n airportops wait --for=condition=Ready pod --all --timeout=180s
kubectl -n airportops port-forward svc/frontend 3080:80
```
Open `http://127.0.0.1:3080` to run a schedule job.
