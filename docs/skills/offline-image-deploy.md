---
name: offline-image-deploy
description: Use when deploying to servers with unstable network by building the app image locally, transferring it over SCP/rsync, loading it on the server, and running compose without server-side builds.
---

# offline-image-deploy

Deploy without server-side image builds. Build once on a stable machine, transfer the image artifact, load it on the server, then run `deploy/scripts/deploy.sh` in no-build mode.

## When to Use

- Production server frequently times out on `apt`, `pip`, or `uv` during Docker build.
- You can SSH/SCP into the server.
- You need predictable, repeatable releases with minimal server network dependency.

## Required Config (Server)

In `deploy/.env.build`:

```env
DEPLOY_BUILD_ON_SERVER=false
DEPLOY_APP_IMAGE=deploy-app
DEPLOY_APP_TAG=latest
DEPLOY_RUNTIME_ENV_FILE=.env
```

If you use custom tags (for example `lumoralingo/app:prod`), keep local build tag and server config identical.

## Local: Build and Export

Build for server architecture (Linux amd64 typical):

```bash
docker buildx build --platform linux/amd64 -t deploy-app:latest --load .
```

Export image archive:

```bash
docker save deploy-app:latest | zstd -T0 -19 -o deploy-app_latest.tar.zst
```

Transfer to server:

```bash
scp deploy-app_latest.tar.zst root@<server-ip>:/root/
```

## Server: Load and Deploy

Load archive:

```bash
zstd -dc /root/deploy-app_latest.tar.zst | docker load
```

Deploy (no build):

```bash
cd ~/Desktop/nce-english-practices/deploy
./scripts/deploy.sh
```

`deploy.sh` defaults to no-build mode and validates that `${DEPLOY_APP_IMAGE}:${DEPLOY_APP_TAG}` exists locally.

## Verification

```bash
docker compose --env-file .env config --images
docker compose --env-file .env ps
./scripts/health-check.sh
```

## Rollback

Keep prior image archives (or local tags). To roll back:

1. Load previous archive with `docker load`
2. Run `./scripts/deploy.sh`

No server rebuild is required for rollback.
