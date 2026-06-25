---
name: Deployment Script Operations
description: Use when deploying with deploy/scripts, managing backups and rollbacks, or validating production health behavior and Docker persistence defaults.
---

# Deployment Script Operations

> **When to use**: 使用 `deploy/scripts/*` 做部署、备份、回滚、健康检查时。

## Core Behavior

- `deploy/scripts/deploy.sh` prunes dangling images (`<none>`) after successful deploy.
- Use `./scripts/deploy.sh --no-prune` when intermediate images are needed for debugging.
- Swap setup in `deploy.sh` degrades gracefully on non-root/restricted hosts (warn-and-continue).

## Backup / Rollback Contract

- `deploy/scripts/prod-backup.sh` creates on-demand SQL backups with metadata (git SHA + Alembic revision).
- Before local-first content library migrations, back up both SQL and the persistent `app-data` volume; imported/downloaded EPUBs live under `/var/lib/lumoralingo/content`, outside the database.
- `deploy/scripts/prod-rollback.sh`:
  - restores from backup
  - auto-creates `pre_rollback` snapshot before destructive restore
  - verifies app-internal health first; ingress health is warning-only

## Docker Persistence Defaults

- `deploy/docker-compose.yml` mounts named volume `app-data` to `/var/lib/lumoralingo`.
- Default `USER_HOME` / `CONTENT_ROOT` point to this mounted volume so downloaded libraries, local libraries, caches, and staging resources survive container recreation.
- The default production app image includes a pruned official Calibre `ebook-convert` binary bundle so local `MOBI`, `AZW`, and `AZW3` books can materialize to EPUB out of the box. The bundled Calibre runtime is `ebook-convert`-only; GUI, content-server, news recipe, and TTS assets may be removed for image size. Custom slim images must keep `ebook-convert` available on `PATH` or via `EBOOK_CONVERT_BINARY`; otherwise those local books remain unsupported and source counts only include already-readable EPUB materializations.
- Production compose now runs `app` and `dictionary-service` as sibling services. `app` should use `DICTIONARY_QUERY_MODE=remote`, `DICTIONARY_SERVICE_BASE_URL=http://dictionary-service:8011`, and `DICTIONARY_SERVICE_MANAGED=false`.
- `dictionary-service` mounts `../resources:/app/resources:ro` just like `app`, but remains internal-only behind nginx.
- `dictionary-service` container health should probe `http://localhost:8011/readyz`; keep `healthz` only as compatibility alias, not as the primary readiness target.
- Public free dictionary deployments use `deploy/docker-compose.dictionary-public-free.yml` instead of the full app stack. That template runs only `dictionary-service`, mounts the audited public artifact root read-only, does not mount `../resources`, disables local import, and binds to loopback by default for a fronting proxy or gateway.

## Environment-Sourced DB Config

- `deploy/scripts/restore.sh` reads `DB_USER` / `DB_PASSWORD` / `DB_NAME` from `deploy/.env`.
- `deploy/scripts/health-check.sh` reads `DB_USER` from `deploy/.env` for `pg_isready`.

## CORS / WS Env Format

- `CORS_ALLOWED_ORIGINS` and `WS_ALLOWED_ORIGINS` are list settings. In deploy env files, use JSON array strings.
- Deploy scripts load `deploy/.env` via `set -a; source .env`, so wrap JSON array values with outer single quotes to preserve inner double quotes.
  - `CORS_ALLOWED_ORIGINS='["http://127.0.0.1:5173","http://localhost:5173"]'`
  - `WS_ALLOWED_ORIGINS='["http://127.0.0.1:5173","http://localhost:5173"]'`
- Without outer single quotes, shell parsing strips JSON quotes (`[http://...]`), causing `pydantic_settings` JSON decode failures during app startup/migrations.
- Avoid empty-string defaults for these list envs in `docker-compose.yml` (use `[]` instead). Empty strings can trigger `SettingsError` during app startup and surface as `502 Bad Gateway` at ingress while the app container fails/restarts.

## Health Check Scope

- `deploy/scripts/health-check.sh` reports both:
  - app-internal health: `app:8000/health`
  - ingress health: `https://localhost/health`

## Ingress Rate Limiting Contract

- `deploy/nginx/nginx.conf` applies HTTPS ingress limits on both API and WS paths:
  - `/api/`: `limit_req zone=req_api burst=40 nodelay`
  - `/ws/`: `limit_req zone=req_ws burst=20 nodelay` + stricter `limit_conn`
- Expected behavior under abusive burst traffic is `429` on `/api` while normal traffic and WS handshakes remain stable.
- Deployment verification after nginx reload should include `cd deploy && ./scripts/health-check.sh` and a brief burst smoke test against `/api`.

## Backup Script Safety

- `deploy/scripts/backup.sh` enforces `PGUSER` / `PGDATABASE` checks.
- `deploy/scripts/backup.sh` uses strict shell mode (`set -euo pipefail`) for safer cron execution.
