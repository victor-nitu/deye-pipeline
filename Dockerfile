FROM python:3.13-slim AS scheduler
WORKDIR /app
COPY pipeline/scheduler.py .
ENV PYTHONUNBUFFERED=1
CMD ["python", "scheduler.py"]

FROM node:24-slim AS frontend
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend ./
RUN npm run build

FROM python:3.13-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY pipeline pipeline
COPY --from=frontend /app/frontend/dist frontend/dist
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
EXPOSE 8080
CMD ["gunicorn", "--bind", "0.0.0.0:8080", "--workers", "1", "--threads", "8", "pipeline.web:create_app()"]
