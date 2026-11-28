FROM python:3.11-slim

WORKDIR /app

COPY services/analytics_service/requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt

COPY shared /app/shared
COPY services/__init__.py /app/services/__init__.py
COPY services/analytics_service /app/services/analytics_service

ENV PYTHONPATH=/app
EXPOSE 8004

CMD ["uvicorn", "services.analytics_service.main:app", "--host", "0.0.0.0", "--port", "8004"]
