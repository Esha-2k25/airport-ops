FROM python:3.11-slim

WORKDIR /app

COPY services/risk_worker/requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt

COPY engine /app/engine
COPY shared /app/shared
COPY services/__init__.py /app/services/__init__.py
COPY services/risk_worker /app/services/risk_worker

ENV PYTHONPATH=/app

CMD ["python", "-m", "services.risk_worker.worker"]
