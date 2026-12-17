FROM node:24.18.0-bookworm-slim AS frontend
WORKDIR /build
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --include=dev
COPY frontend/index.html frontend/tsconfig.json frontend/vite.config.ts ./
COPY frontend/public ./public
COPY frontend/src ./src
ARG VITE_FIREBASE_API_KEY
ARG VITE_FIREBASE_APP_ID
ARG VITE_GOOGLE_SIGN_IN=false
RUN npm run build

FROM python:3.12-slim-bookworm
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
WORKDIR /app
COPY backend/requirements.txt ./requirements.txt
RUN python -m pip install --no-cache-dir -r requirements.txt
COPY backend/app ./app
COPY deploy/railway_app.py ./deploy/railway_app.py
COPY --from=frontend /build/dist ./frontend/dist
USER 10001:10001
CMD ["/bin/sh", "-c", "exec python -m uvicorn deploy.railway_app:app --host 0.0.0.0 --port \"${PORT:-8000}\" --workers 1 --no-access-log"]
