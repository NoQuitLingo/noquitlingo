---
name: offline-image-deploy
description: Deploy locally built App and Gateway images to a single Linux host over SSH without a registry.
---

# Offline Image Deploy

The local-image transport uses one gzip-compressed `docker save` archive plus a
small Release descriptor. It does not create an all-in-one Bundle and does not
transfer PostgreSQL on ordinary updates.

Use an authenticated transport such as SSH. Treat the manifest/bootstrap pair
as trusted Release metadata and transfer the two files generated together.

See [Single-host Deployment](self-host-release.md) for lifecycle and data
ownership contracts.

## Build

```powershell
./scripts/build-self-host-release.ps1 `
  -Version v0.2.0 `
  -Platform linux/amd64 `
  -PreviousManifest previous-release-manifest.json
```

Output:

```text
dist/self-host/noquitlingo-self-host-v0.2.0-linux-amd64/
  release-manifest.json
  release-bootstrap.env
  images/noquitlingo-images-v0.2.0-linux-amd64.tar.gz
```

## Install Runtime

Copy the small host Runtime once, or whenever `runtime-version` changes:

```bash
scp -r deploy/self-host root@<server-ip>:/root/noquitlingo-runtime
ssh root@<server-ip> \
  'bash /root/noquitlingo-runtime/install-runtime.sh /root/noquitlingo-runtime'
```

## Transfer And Install

```bash
scp \
  dist/self-host/noquitlingo-self-host-v0.2.0-linux-amd64/release-{manifest.json,bootstrap.env} \
  dist/self-host/noquitlingo-self-host-v0.2.0-linux-amd64/images/*.tar.gz \
  root@<server-ip>:/root/noquitlingo-release/
```

On first install:

```bash
cp /root/noquitlingo-runtime/.env.example /root/noquitlingo.env
# Configure secrets and absolute protected-data paths.
sudo noquitlingo install /root/noquitlingo-release/release-manifest.json \
  --image-archive /root/noquitlingo-release/noquitlingo-images-v0.2.0-linux-amd64.tar.gz \
  --env-file /root/noquitlingo.env
sudo noquitlingo status
```

For update:

```bash
sudo noquitlingo update /root/noquitlingo-release/release-manifest.json \
  --image-archive /root/noquitlingo-release/noquitlingo-images-v0.2.0-linux-amd64.tar.gz
sudo noquitlingo status
```

`noquitlingo` loads the archive once and verifies the loaded App/Gateway image IDs
against the manifest. Future registry transport uses the same manifest and
lifecycle commands while omitting `--image-archive`. `install` is only for an
empty host; every later App Release uses `update`.
