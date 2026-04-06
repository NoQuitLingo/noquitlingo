# syntax=docker/dockerfile:1
# Stage 1: Build Web App
FROM node:20-slim AS builder
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable

WORKDIR /app

# Copy root config files
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json ./

# Copy package.json files for all workspaces to install dependencies effectively
# We copy the source structure but only package.jsons first to leverage layer caching
COPY apps/web/package.json ./apps/web/package.json
COPY apps/mobile/package.json ./apps/mobile/package.json
COPY apps/backend/package.json ./apps/backend/package.json
COPY packages/api/package.json ./packages/api/package.json
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/store/package.json ./packages/store/package.json
COPY packages/ui-tokens/package.json ./packages/ui-tokens/package.json

# Copy patches directory for pnpm patch functionality
COPY patches ./patches

# Install dependencies (frozen lockfile for reproducibility)
# This layer will be cached unless pnpm-lock.yaml or package.json files change
RUN --mount=type=cache,target=/pnpm/store pnpm install --frozen-lockfile

# Copy source code
COPY apps/web ./apps/web
COPY packages ./packages

# Build the web application
# NOTE: On low-memory VPS (2GB), Node can OOM during Vite's chunk rendering.
# --concurrency=1 avoids parallel builds; NODE_OPTIONS caps V8 heap to ~1GB.
RUN --mount=type=cache,target=/pnpm/store NODE_OPTIONS="--max-old-space-size=1024" pnpm turbo build --filter=@lumoralingo/web --concurrency=2

# Stage 2: Python Backend
FROM python:3.11-slim

WORKDIR /app

# Optional dictionary toolchain toggle.
# Keep disabled for normal runtime images to avoid shipping python-lzo toolchain.
ARG INSTALL_DICTIONARY_TOOLCHAIN=false

# Install system dependencies.
RUN apt-get update && apt-get install -y \
    build-essential \
    libpq-dev \
    curl \
    && if [ "$INSTALL_DICTIONARY_TOOLCHAIN" = "true" ]; then apt-get install -y liblzo2-dev; fi \
    && rm -rf /var/lib/apt/lists/*

# Copy backend dependency files
COPY pyproject.toml uv.lock .

# Install uv (Python package manager)
RUN pip install --no-cache-dir --retries 3 --timeout 120 uv \
    || (echo "[docker-build] pip install uv failed on default index, retrying with tuna mirror..." \
        && pip install --no-cache-dir --retries 3 --timeout 120 -i https://pypi.tuna.tsinghua.edu.cn/simple uv)

# Install Python dependencies with caching.
# Runtime image does not include dictionary extra by default.
RUN --mount=type=cache,target=/root/.cache/uv \
    if [ "$INSTALL_DICTIONARY_TOOLCHAIN" = "true" ]; then \
        uv sync --frozen --extra dictionary --no-install-project; \
    else \
        uv sync --frozen --no-install-project; \
    fi

# Copy application code (backend logic in root and app folder)
COPY app ./app
COPY scripts ./scripts
COPY alembic ./alembic
COPY alembic.ini .

# Copy built frontend assets from Stage 1
COPY --from=builder /app/apps/web/dist /app/apps/web/dist

# Environment variables
ENV PYTHONUNBUFFERED=1
ENV PATH="/app/.venv/bin:$PATH"

# Expose port
EXPOSE 8000

# Run the application
# We use app.main:app (FastAPI) which serves static files from the copied dist
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
