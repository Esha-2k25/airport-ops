FROM python:3.11-slim

WORKDIR /app

COPY services/operations_api/requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt

COPY engine /app/engine
COPY shared /app/shared
COPY services/__init__.py /app/services/__init__.py
COPY services/operations_api /app/services/operations_api

ENV PYTHONPATH=/app
EXPOSE 8001

CMD ["uvicorn", "services.operations_api.main:app", "--host", "0.0.0.0", "--port", "8001"]
