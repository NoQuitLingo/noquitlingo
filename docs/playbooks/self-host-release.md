---
name: Single-host Deployment
description: Build, transfer, install, update, roll back, restore, or operate the manifest-driven single-host Docker runtime.
---

# Single-host Deployment

## Contract

There are two independent single-host installation methods. The
[standalone Compose file](../../deploy/compose/compose.yml) uses the same App
and Gateway images as the managed Runtime, without installing the host CLI.
The rest of this playbook describes the managed Runtime unless noted otherwise.

Each application Release consists of:

- a small `release-manifest.json` plus `release-bootstrap.env`;
- versioned App and Gateway images;
- an optional gzip-compressed Docker image archive for SCP or private S3 transport.

PostgreSQL is host runtime state. It is selected through
`shared/runtime.env`, which persists both image ref and expected image ID. It is
not included in normal image archives and is not restarted by ordinary App
updates.

## Standalone Compose

Follow the [one-file installation](../../README.md#option-1-docker-compose).
Use `NOQUITLINGO_VERSION` with `deploy/compose/compose.yml` for local image
qualification. The [release builder](#github-hosted-installer) puts the tested
version into the downloadable `compose.yml` for both images and the App's
version report. Verify both multi-platform tags before publishing. The README
links to `releases/download/vX.Y.Z/compose.yml` for the promoted server, not a
floating Docker tag or the repository-wide Latest release.

The password job runs before PostgreSQL. The init job uses the packaged
database helper to provision roles and migrate to the image's Alembic head
before the App starts. Only the runtime credentials reach the App. The Gateway
binds to loopback; the operator owns external TLS and backups. Keep all named
volumes together. Do not attach the managed Runtime to these volumes or use
its upgrade, backup, or recovery commands on this project.

## Runtime

`deploy/self-host/` is the host Runtime source. It contains `noquitlingo`, Compose
files, the backup script, environment template, and `runtime-version`.
Install it independently from an App Release:

```bash
sudo bash ./deploy/self-host/install-runtime.sh ./deploy/self-host
noquitlingo version
```

The installer creates:

```text
/opt/noquitlingo/
  active-runtime -> runtimes/<runtime-version>
  runtimes/<runtime-version>/
  current -> releases/<app-version>
  previous -> releases/<app-version>
  releases/<app-version>/
    release-manifest.json
    release-bootstrap.env
  shared/
    .env
    runtime.env
    compose.override.yml
    maintenance/enabled
    data/{app,postgres,resources,dictionary-artifacts,tls,acme}/
    cache/podcast/
    backups/
```

`/usr/local/bin/noquitlingo` points to `active-runtime/noquitlingo`. App updates do not
replace the Runtime. A Release manifest declares its minimum compatible Runtime
version. Bump `deploy/self-host/runtime-version` whenever installed Runtime
files or lifecycle behavior change; an existing Runtime version is immutable.
Runtime text files are compared and installed with canonical LF line endings so
a Windows CRLF checkout does not create false content drift. The pre-commit
hook compares installed Runtime files in the Git index with `HEAD` and requires
an increased `runtime-version` for content changes. Stage the version bump with
the changed Runtime files.

The deploy helper compares the committed Runtime with the target's installed
copy before building or uploading and reports the differing file. The installer
checks again before activation. Runtime versions are stable numeric
`MAJOR.MINOR.PATCH` values, and the installer never activates an older Runtime
over a newer one.

The first public Runtime (`1.0.0`) inherited the features of the final preview
(`2.5.13`). Only the version marker changed in the installed files. The staged
check allows that reset once; later changes must increase the version. The
public baseline is for clean hosts, not in-place upgrades of preview hosts.
Use `noquitlingo version` to check the active Runtime and the Release manifest
for its minimum. The App and Runtime have separate version numbers.

## Deployment information privacy

- Treat tracked code, tests, plans and reports as public: use example hosts and
  relative paths instead of real SSH targets, usernames or personal directories.
- Keep real deployment targets in Git-ignored operator configuration; track only
  generic scripts and placeholder examples. Keep credentials outside tracked files.
- Before committing, inspect `git diff --cached` and verify private files with
  `git check-ignore -v`. Adding an ignore rule does not untrack existing files.
- Before making a repository public, check all branch/tag history and PR refs.
  Force pushes and closing PRs do not purge GitHub's old refs or cached objects.

## Deployment targets

The tracked helper `scripts/deploy_app.py` requires an operator-owned JSON file
via `--config`. Copy [the example](../../deploy/deployment-targets.example.json)
to an external or Git-ignored file. The example defaults to `staging`.

To add a target:

1. Configure its OpenSSH alias, key, port and host-key trust. The helper uses
   `BatchMode=yes`, so SSH key authentication must work without a password prompt.
2. Add a named entry under `targets` with `host` (SSH alias, hostname or
   `user@hostname`), `remote_dir` (absolute upload staging path writable by the SSH
   user), and optional boolean `use_sudo` (default `false`). The
   [public website](../../deploy/landing/README.md) uses the same `host` and
   `use_sudo` unless `website_host` selects an unprivileged website login. Set
   `website_domain` for each website target and set up its gateway mount and
   virtual host once. The publisher verifies the configured origin.
   Put custom ports and keys in OpenSSH configuration. Staging
   paths allow letters, digits, `_`, `.`, `/` and `-`, without `.` or `..` path
   components; staging does not change the Runtime root `/opt/noquitlingo`.
3. Set each target's `environment` to `development`, `staging` or `production`.
   A target named exactly for its environment can omit this field. `self-hosted`
   describes how the service runs, not its environment. Only use a non-production
   target as `default_target`. `--target` overrides the default. Aliases point
   directly to existing targets and cannot shadow names or contradict an
   environment label.
4. Initialize a fresh server using
   [Runtime installation and first install](../../deploy/self-host/README.md#install-runtime)
   before using this update helper. It reads an existing current Release and
   manifest, requires PostgreSQL 17, and currently builds for `linux/amd64` only.
   The general Runtime also supports ARM64.
5. After an explicit request to verify that host, check the selected target:

   ```bash
   uv run python scripts/deploy_app.py --config /private/deployment.json --target staging --health --non-interactive
   ```

After alias resolution, production requires both an explicit `--target` and
`--confirm-production` on every invocation. Use this flag only with explicit
approval for that operation. Unlabelled custom targets require the same
precautions until classified. A confirmation on a development or staging target
is rejected. `--non-interactive` does not bypass these checks.

Target selection applies to normal deployment, `--blue-green`, `--drain`,
`--health`, `--build-only` and `--manifest`; each invocation operates on one host.
Even `--build-only` reads that host's current version and manifest. Sudo passwords
use the existing hidden terminal prompt; `--non-interactive` fails before
build/upload if sudo authorization is unavailable. Keep passwords out of JSON.
The helper discovers the website from the selected host's ingress settings;
`--origin https://deployment.example` is an explicit override.

### Operator-managed updates

A target can opt into an existing private launcher via a named `operator_profile`
(not a path or command). The tracked helper refuses a normal rollout for that
profile without its launcher. The launcher can supply a separate operator step
and expose `--policy-only`, which uses the selected healthy host without building,
staging or changing a public Release. Health, drainage and build-only modes do
not apply private changes. After interrupted blue/green drainage, finish `--drain`
then run the launcher's `--policy-only` for the same target to reconcile and verify.

Online files are applied after a successful Release update. Offline changes are
incompatible with `--blue-green` and require interactive confirmation. Schema
changes use the Runtime's pre-update backup. For the same schema or no Release
change, `noquitlingo backup --defer-start --yes` (public Runtime 1.0.14+) verifies a
backup and leaves ingress closed and managed writers stopped. Stop external
writers separately. Both offline paths require an independent operator check
before `resume`, then verify the live deployment. On failure inspect maintenance,
the selected Release and the verified backup; do not blindly resume or repeat a
migration. See the
[stopped-writer handoff](../../deploy/self-host/README.md#keep-maintenance-until-an-offline-migration-is-complete).

## Backend blue/green updates

Use `noquitlingo update --blue-green` to require blue/green deployment and
`noquitlingo drain [--timeout SECONDS]` to continue an unfinished deployment.
This path requires deployment protocol 1 in both App images, identical Gateway
image IDs, compatible persisted content formats, and either an unchanged schema
or reviewed online Alembic expansions. Install the first protocol-aware Release
through the existing maintenance path. For subsequent backend-only Releases,
use the tracked local helper with
[operator-owned target configuration](#deployment-targets):

```bash
uv run python scripts/deploy_app.py --config /private/deployment.json --target staging --blue-green
# Resume the same deployment after a migration failure, startup failure, or drain timeout.
uv run python scripts/deploy_app.py --config /private/deployment.json --target staging --drain --drain-timeout 900
```

`--blue-green` builds the App and retains the exact previous Gateway/Web image
reference. The image archive carries only the new App; the verified Gateway
image already exists on the host. The shared builder exposes this as
`-ReuseGateway -PreviousManifest <manifest>`. Supply a NoQuitLingo v2 manifest
with `runtime.minimum_noquitlingo_version` for any build based on a previous Release.
Use a full build to change repositories: reuse preserves the existing Gateway
reference and ID, including an explicit operator pin. Web/Gateway source changes are not
part of such a Release. Ordinary `noquitlingo update` automatically selects blue/green
for an eligible candidate. `--blue-green` makes eligibility mandatory.

Declare `online_expand = True` at module level in each Alembic revision that has
passed development and review for online expansion. Check that the serving App
can keep reading and writing during the migration and after the new App has
written data. Review DDL lock duration on representative data and keep failed
upgrades safe to retry from the starting revision. The host reads
the exact observed-to-target revision interval from the candidate image and
requires the Boolean marker on every revision for blue/green.

The host records the starting and target revisions before upgrading the schema
while the old App serves. The candidate starts after PostgreSQL reports the
target revision, then follows the normal readiness, cutover, and drain steps.
Backups run independently of this deployment.

The Runtime selects Gateway's Compose dependency from the active backend slot.
Starting Gateway after a blue/green cutover waits for that slot's health,
without starting the retired `app` service. Operator Compose overrides remain
last and must not restore a dependency on a retired slot. Certificate renewal
should use webroot validation and `noquitlingo reload-tls`, not stop/start hooks; see
[HTTPS and legacy renewal migration](../../deploy/self-host/README.md#https).

Runtime `1.0.36` makes the selected service (`app`, `blue` or `green`) resolve
through Docker DNS every few seconds. The upstream includes its own resolver
and shared zone for compatibility with existing Gateway images (open-source
Nginx 1.27.3+). Installing Runtime files alone does not reload running workers.
A normal application startup or `noquitlingo reload-tls` upgrades the previous
static route in place, preserving its slot and worker listener. Do not edit
`upstream.conf` during a pending switch. Standalone Compose gets the same
address refresh from the updated Gateway image.

The rolling probe connects directly to the Compose Gateway. For HTTPS, Host
and SNI use `AUTH_SOCIAL_PUBLIC_ORIGIN` (or the native origin if set alone),
then the guided authority or `HTTPS_SERVER_NAME` and `HTTPS_PORT` when no
public origin is set. Public origins and guided certificates require trusted TLS;
unguided installations without a public origin can use a private CA. The probe
requires HTTP 200 and exactly one matching `X-NoQuitLingo-Instance`.

The Gateway stays running. It reloads a single selected upstream, verifies the
new instance's identity, and waits for its previous Nginx workers to retire.
Only then is old-instance ingress sealed. Admitted HTTP requests, streams,
WebSockets, detached work and physical storage work must all finish before the
old container is stopped. A drain timeout keeps both containers running with
new traffic on the new instance. The default observation timeout is 300 seconds;
there is no background watcher or automatic retry after the command exits. Run
the helper's `--drain` on the same target (or `noquitlingo drain` on that host) to
continue checking and stop the old App once safe. A long WebSocket can keep
drainage pending indefinitely.

State lives in `shared/deployment/` (routing, slot images and deployment phase)
and the shared App directory `.deployment/` (instance identities and OS locks).
These locks require one host and a local filesystem with reliable `flock`;
NFS, multiple hosts and separate App volumes are unsupported. During overlap,
new-instance startup skips global recovery and independent producers wait for
the old instance's clean exit. Upload session mutation and managed byte reader
protection span both processes. An uncertain crashed peer prevents automatic
producer takeover and subsequent overlap; inspect and use the maintenance
recovery path. Do not remove lock files to resolve a live deployment.

Blue/green requires Python 3.10 or newer (`python3`) on the host and additional free RAM. The default
preflight requires 1024 MiB available; `BLUE_GREEN_MIN_AVAILABLE_MB` can set an
operator-measured startup budget. For a single deployment, pass
`--blue-green --min-available-mb <MiB>` to `noquitlingo update` or the local
helper without modifying host configuration. The memory check gates candidate
startup. Gateway/Web changes and ineligible schema or
content changes use the maintenance flow. Rollback, restore, backup and ordinary
lifecycle changes are blocked while a blue/green transaction is unfinished.

The opt-in regression uses an existing local App image as the dependency base
and creates disposable PostgreSQL/App/Gateway containers and volumes:

```bash
NOQUITLINGO_BLUEGREEN_TEST_APP_IMAGE=noquitlingo/app:<local-release>-amd64 \
  uv run pytest tests/e2e/test_self_host_bluegreen.py -s --tb=short
```

It checks uninterrupted HTTP probes, held SSE/download/WebSocket connections,
physical background work, retained timeout/resume, repeated slot reuse, online
schema expansion, App-only rollback, a solo restart and a selected-slot IP
change without reloading Gateway. Synthetic routes and migration fixtures are
scoped to the disposable test image.
Staging acceptance can use an authenticated product WebSocket such as Voice Lab
`/api/voice-lab/live/echo`, continuous readiness/authenticated HTTP probes, and
`--drain-timeout 5` to prove retention before closing the connection and running
`--drain`. Compare Gateway container/master and PostgreSQL identities before
and after, and require the old boot's clean exit record. Readiness alone does
not prove long-connection drainage or host memory capacity.

## Database identities and service configuration

The Runtime requires Docker Compose 2.30 or newer for literal generated
`env_file` values. Compose resolves the operator-owned `.env` through a dedicated
configuration input; the CLI then writes root-readable files under
`shared/service-envs/`. It never sources `.env` as shell code. App receives only
backend Settings fields, validated fields from selected
[speech recognition profiles](environment-configuration.md#speech-recognition-profiles)
and its runtime `DATABASE_URL`. The App ignores dotenv values for speech
profiles. The renderer excludes bootstrap, migration and backup credentials.
Database URLs in `.env` must address the managed `postgres:5432` database;
external database routing is outside this single-host lifecycle contract.

`DB_USER` / `DB_PASSWORD` remain PostgreSQL bootstrap and restore administrator
inputs. Persist the generated role credentials with the installation; ordinary
configuration rendering reuses them. Three non-superuser login roles serve
separate purposes:

| Identity          | Authority                                                                                                                                                                           | Durable database-local time budgets               |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `lumora_runtime`  | CONNECT, schema USAGE, application table DML and sequence USAGE/SELECT; no ownership, CREATE, TEMP, TRUNCATE, administrative role membership or Alembic writes                      | statement 30 s, lock 2 s, idle transaction 30 s   |
| `lumora_migrator` | Owns inventoried application objects in `public`; creates schema objects, has database TEMP for migration scratch tables, and runs exact Alembic targets through a one-shot service | statement 15 min, lock 5 s, idle transaction 60 s |
| `lumora_backup`   | Complete application table/sequence reads; BYPASSRLS only when the application schema actually has RLS tables                                                                       | statement 30 min, lock 5 s, idle transaction 60 s |

Only the migrator receives database TEMP: historical migrations
use temporary aggregation tables even during a fresh install. Runtime and backup
roles retain no TEMP privilege; do not run migrations as the bootstrap
administrator to work around a missing grant.

The administrator provisions roles and transfers inventoried non-extension
objects individually. It must not blindly `REASSIGN OWNED` from a superuser.
Extension-owned objects stay with their existing owner. Existing and future
migrator-owned tables/sequences receive explicit grants; the runtime cannot
become the migration owner. Provisioning is transactional and takes a bounded
lock wait. It runs before backups/migrations and before application services
start, including after SQL restore. A failed provision leaves maintenance in
place for lifecycle commands that entered maintenance.

To apply these role settings to an existing supported Release, install a
compatible Runtime, enter maintenance and stop App and any operator-managed
writers. Run `noquitlingo resume` to provision the roles and recreate App with
its generated environment. Preserve `shared/.env` and `shared/service-envs/` in
host configuration backups. Restored SQL intentionally contains neither role
passwords nor ownership/grants; provisioning reapplies them before App starts.

Changing role budgets requires reprovisioning and new database connections;
these are durable defaults rather than limits that PostgreSQL makes impossible
for a session to override. Keep migrations, backup reads and optional index
maintenance out of the request identity. Do not print generated environment,
role credentials, expanded Compose configuration, or raw connection errors in
shared reports.

## Build

`scripts/deploy_app.py` (including `--build-only`) pins the local `HEAD` commit
and exports a temporary snapshot. The builder, Docker contexts, Alembic checks,
and staged Runtime files all come from that snapshot. Commit the updated builder
and migration tools before first use. Staged, unstaged, and untracked changes are
left untouched. Operator configuration and credentials remain outside the snapshot.

For manual packaging, the standalone builder can still build the workspace:

```powershell
./scripts/build-self-host-release.ps1 `
  -Version v0.2.0 `
  -Platform linux/amd64 `
  -PreviousManifest previous-release-manifest.json
```

App and Gateway share one Web builder. Its prune stage uses the pinned Turbo
version to generate a Web-only lockfile, workspace manifests, and patches.
Copy those inputs **before** `pnpm install --frozen-lockfile` so an unrelated
workspace change does not reinstall Web dependencies. When adding a Web workspace
dependency, include its directory in the Web source copy after installation.
Keep the shared `tsconfig.json` platform-neutral and available to the workspace
TypeScript configs that extend it. Mobile's Expo base config belongs under
`apps/mobile/`. `tests/test_dockerfile_runtime_layout.py` guards the Docker layout.
Keep root and nested `.env`, `.env.*`, `.dev.vars`, and `.dev.vars.*` files out
of Docker build contexts; operator S3/Cloudflare credentials are runtime inputs,
never image inputs.

The App uses Debian Trixie's security packages for `ffmpeg` and `ffprobe`. Keep
its build and runtime Python stages on the same pinned base. When qualifying a
security rebuild, refresh the App stage's APT layer instead of reusing a cached
package install.

For Comic CBR/RAR support, the App installs a checksum-verified official `7zz`
for each architecture. The image keeps `/usr/bin/7z`, `7za`, and `7zr` as aliases
of that one binary, not a second distro implementation. Preserve the image's
`Rar` and `Rar5` capability checks and verify representative compressed RAR5
extraction when changing this tooling.

The builder records the source commit and `release.source_dirty` in the
manifest. The deployment helper builds from committed source and records
`source_dirty=false`. The builder creates App and Gateway and keeps the supplied
PostgreSQL binding. The deployment helper takes the binding from the
selected host's `noquitlingo status` (the Runtime pin must match the running image),
not from an older Release manifest. The builder writes:

```text
dist/self-host/noquitlingo-self-host-v0.2.0-linux-amd64/
  release-manifest.json
  release-bootstrap.env
  images/noquitlingo-images-v0.2.0-linux-amd64.tar.gz
```

The image archive is one gzip-compressed `docker save` stream containing only
App and Gateway. It is transport, not the Release identity. Registry-backed
deployment may omit it. Automatic archive reuse requires the NoQuitLingo App
and Gateway repositories; use an explicit manifest for a custom archive.

For an interrupted build, `-Force` only reuses an empty output directory
or one containing just an empty `images/` directory. Automatic selection skips
occupied versions, including partial archives without a manifest. An explicit
version never advances: inspect the files and choose a new version, or use
`--manifest` for an exact retry of a completed bundle.

An ordinary deployment reuses the last full App/Gateway archive if this helper
built and verified it, it matches the current Git commit exactly, all bundle
files are valid, and its version is newer than the selected host's. If the
retained descriptor lists a different PostgreSQL 17 image, the helper writes a
temporary manifest/bootstrap pair with the selected host's verified Runtime pin.
It uses the same App/Gateway archive without rebuilding or changing PostgreSQL
or the original bundle. `--s3` changes only how the archive is uploaded.

If there is no eligible local archive, the helper prints why and builds from the
current commit, skipping completed local bundles. An explicit version, `--bump`,
`--build-only`, or `--blue-green` does not auto-reuse the archive.

Use `--manifest` to select an exact trusted descriptor explicitly. Keep the
matching bootstrap and archive beside it. An explicit manifest must match the
target's PostgreSQL image identity; it is not rewritten. The helper rejects
dirty-source manifests, uses the manifest's Git commit for Runtime files, and
rehearses changed migrations in its exact App image, even if `HEAD` has moved.
A legacy manifest marked clean is not proof it was built from an export.

### Migration rehearsal

The builder reads the Alembic head from the built App image. If the head differs
from the target's revision, it runs the migration round trip in that same image
against disposable local PostgreSQL before saving or uploading the bundle.
Reuse repeats the check for the selected target when its revision differs;
if the exact image isn't local, the gate loads it from the retained archive.

Validate old and new App compatibility during development and review before
adding the `online_expand` marker. For destructive migrations or changes that
reinterpret existing data, follow the [Production Migration Continuity Gate](database-management.md#production-migration-continuity-gate).
Restore a recent verified production backup into a disposable database, upgrade
to the exact candidate revision, compare affected user-visible state before and
after, and exercise affected cross-client flows. Intentional data loss requires
owner approval and a tested recovery path before `noquitlingo update`.

### Local Docker readiness

The image builder and standalone migration gate check the selected Docker
engine before doing Docker work. If a recognized local Docker Desktop endpoint
is unavailable, they launch the installed Desktop application and wait up to
120 seconds total for a Linux engine. Each CLI probe has its own bounded timeout.
An already-ready engine is left running; remote/custom endpoints are not replaced
with Desktop, and Windows-container mode must be changed manually. The preflight
does not install software, change Docker contexts, or bypass migration checks.

Run only the readiness check, without building images or deploying:

```bash
uv run --no-project python scripts/self_host_docker.py
```

If startup times out, open Docker Desktop and resolve any WSL/startup prompts
before retrying. `--timeout-seconds` adjusts the standalone check's wait budget.
The migration gate's `--check-only` needs Docker and the exact local
`--app-image` but checks only its revision graph, without starting PostgreSQL.

### Local artifact cleanup

After a verified deployment or completed drain, cleanup keeps the just-deployed
local bundle and its versioned App/Gateway amd64 tags, if present. It also keeps
build directories without a valid manifest and bootstrap pair, along with
their versioned tags. It removes other matched Release artifacts and bounds
the active BuildKit cache at 20 GB. Keep the manifest, bootstrap, and archive
together under `dist/self-host`. Select the
second host with `--target`; the helper checks it before reusing the bundle. It
does not deploy to a second host automatically.

The host keeps its own `current` and `previous` Releases for rollback. Both
host and local cleanup protect image references held by retained Releases.
In particular, a backend-only Release can still need an older Gateway tag
when the directory that originally built it is retired. A local cleanup
failure is reported separately from deployment success.

Preview the scoped policy manually (the default is read-only):

```powershell
uv run python scripts/cleanup_local_self_host_artifacts.py --keep-version v0.2.0 --keep-incomplete
```

Substitute the Release you want to keep. Add `--apply` after reviewing the plan.
Omitting `--keep-incomplete` also selects interrupted builds. Without either
retention option, a manual apply removes all matching local Releases.
The script considers only exact-name direct children under `dist/self-host`;
malformed manifests, links, and unrelated directories are retained with a
warning. Only the local `noquitlingo/app` and `noquitlingo/gateway` amd64
Release tags are eligible. Registry publication is separate. Cleanup never invokes
global Docker prune or removes containers, volumes, PostgreSQL images, or
unrelated images. BuildKit cache is shared across local builds, so its 20 GB
cap applies to the active builder, not only NoQuitLingo layers.

## Transfer

Transfer the Runtime directory when `runtime-version` changes. Transfer each
App Release as its manifest/bootstrap pair plus the optional App/Gateway image
archive. Use an authenticated transport such as SSH; the manifest is trusted
Release metadata and must remain paired with the bootstrap generated beside it.

On the host, install or confirm the Runtime before applying the App Release:

```bash
sudo bash ./install-runtime.sh .
noquitlingo version
```

Internal automation may wrap build, transfer, Runtime installation, update, and
health verification. That automation is not part of the distributed Self-host
Runtime contract. Ordinary deployment must not implicitly commit or push source
changes, and source verification belongs before deployment.

### GitHub-hosted installer

Both platform descriptors must pin SHA-256 digests from `noquitlingo/app` and
`noquitlingo/gateway` on Docker Hub. PostgreSQL has its own independent pin.
Publishing images alone does not update downloads. Use a new Release version,
stage both descriptors together and keep prior recovery archives: deleting a
repository does not redirect an old digest to a different one.

Package **one immutable GitHub Release** per stable self-host tag `vX.Y.Z` in
`NoQuitLingo/noquitlingo`. Keep source, templates and the plain server version
on `main`. Do not commit generated downloads or run
`deploy/self-host/install-public.sh` directly.
From the reviewed checkout, supply the two verified platform descriptor
directories, the existing Ed25519 signing key outside the checkout and an empty
output directory outside Git. The builder derives the public key, never uploads
anything and does not need Docker credentials.

```bash
python scripts/build_self_host_downloads.py --output "$DIST" \
  --private-key "$RELEASE_PRIVATE_KEY" "$AMD64_RELEASE_DIR" "$ARM64_RELEASE_DIR"
(cd "$DIST" && sha256sum --check --strict SHA256SUMS)
```

Attach exactly `compose.yml`, `noquitlingo-install.sh`, `runtime.tar.gz`,
`release-linux-amd64.tar.gz`, `release-linux-arm64.tar.gz`, `stable` and
`SHA256SUMS` to the ordinary **draft** for the version in the descriptors.
Use `NoQuitLingo Server X.Y.Z` as the title, matching `NoQuitLingo Mobile X.Y.Z`
and `NoQuitLingo Desktop X.Y.Z`. Keep the `v` in the server tag only. Put the
summary in the release notes, not the title.
Keep Docker images on Docker Hub. Each platform archive contains just
`release-manifest.json` and `release-bootstrap.env`; offline installs still use
the extracted pair. Verify the draft target, tag, public key continuity,
signature and all seven downloaded files before approval. Keep GitHub release
immutability enabled. Never replace an already published asset.

#### Promote the server after publication

`deploy/self-host/stable-version` is a single `vX.Y.Z` line on `main`, **not**
the next build version or `runtime-version`. Do not bump it in a release PR.
After approval, publish the stable server draft as Latest for older CLIs.
Keep `--latest=false` on the **final** publication of Desktop and Mobile drafts,
not only on draft creation. Their releases never advance the server version.

[Promote self-host release](../../.github/workflows/self-host-stable.yml) runs
on publication. It checks the immutable server release, tag ancestry on `main`,
public assets and signed index before updating the version and versioned README
links in one non-forced commit. Only the public verification key is needed.
Sync that commit back into `dev` before the next merge. A build, draft or
failed verification leaves the old version in place.

If a publish used `GITHUB_TOKEN` (no follow-up release event), a concurrent
push won, or delivery failed, check the current `main` version and run the same
workflow manually on `main` with the **already published** server tag. An
older version is refused. If branch policy blocks the push, keep the policy:
run `python scripts/promote_self_host_release.py vX.Y.Z` from a clean, up-to-date
`main` checkout with the release tag, full history, GitHub CLI, curl and OpenSSL;
review the resulting metadata-only change through the normal PR process.
Verify the Raw version after caches refresh and the public legacy
`releases/latest/download/` paths for `compose.yml`, `noquitlingo-install.sh`,
`stable` and `SHA256SUMS`. Publication and promotion are separate operations.

The installer pins `releases/download/vX.Y.Z/runtime.tar.gz` by SHA-256.
Runtime 1.0.35+ reads the official version once from GitHub Raw, then verifies
the Ed25519-signed v2 `stable` index **at that exact tag**, requires its version
to match, and checks the platform archive hash before extraction. The plain
line selects a release; it does not authorize its bytes. Never fall back to
Latest on a failed official lookup. Keep the frozen `self-host-downloads`
branch for the v1.0.1 installer and GitHub Latest for Runtime 1.0.34. To migrate,
refresh the guided installer once with the same trusted key and use
`sudo noquitlingo update`, not `install`. App updates do not replace the CLI.

### Private S3 relay

The helper uses SCP by default. Add `--s3` to route the image archive through the
private bucket configured in `.env.apk.s3` at the repository root. This option
works with `--blue-green` and exact manifest retries that include a local image
archive.

```bash
uv run python scripts/deploy_app.py --config /private/deployment.json --target staging --s3
```

The deployment helper loads the configuration locally. It uses a unique key under
`deploy-transfers/` and sends a 30-minute presigned download link over SSH stdin.
Archives larger than 64 MiB use multipart upload with 64 MiB parts and at most four
concurrent uploads; smaller archives use a single PUT. The completed upload is
still one private object, not a collection of chunk objects.

The SSH user needs Python 3.10 or newer (`python3`) on the target; no remote S3 SDK
or credentials are needed. The helper transfers the manifest, bootstrap, Runtime
files and a standalone downloader over SSH. The downloader fetches 64 MiB byte
ranges with at most four workers into a temporary archive, validates each range
and checks the complete SHA-256 before atomically publishing it in staging. Only
then can the helper install or switch the Release.

The archive limit remains 5 GiB. Grant the local S3 credentials write, read, delete
and multipart-abort access under `deploy-transfers/`, including version-specific
read and delete on a versioned bucket. Completing a multipart upload consumes its
parts; the helper removes the resulting exact object version at the end of
deployment and attempts removal when the run unwinds after an error. Failed
multipart uploads are aborted, and temporary remote download files are removed.
For an interrupted or failed cleanup, use the exact printed `deploy-transfers/`
key to remove leftover object versions or abort its incomplete multipart upload.
Configure a bucket lifecycle rule to abort abandoned multipart uploads as a
backstop for forced termination or a lost upload-creation response.

## Install And Update

Fresh install with locally transferred images:

```bash
sudo noquitlingo install ./release-manifest.json \
  --image-archive ./noquitlingo-images-v0.2.0-linux-amd64.tar.gz \
  --env-file ./noquitlingo.env
```

After health checks (and guided HTTPS verification, if applicable), interactive
installs offer [first-admin setup](user-administration.md#first-administrator).
Unattended installs skip it. Run `sudo noquitlingo setup-admin` on the host to
finish later. This needs Runtime 1.0.13 or newer and an App image with
`scripts/user_admin.py setup-admin`; publish both for the first rollout.

Starting with Runtime `1.0.19`, the first interactive install prints the
[optional AI setup examples](../../deploy/self-host/README.md#ai-setup) after
admin creation or a skip. Run `sudo noquitlingo guide` to view them offline without
reading the operator's `.env` or contacting the App.

The deployment helper updates an existing installation. To offer the same
prompt after a successful full or backend-only deployment, add `--setup-admin`.
It opens a separate SSH terminal on that target; sudo may prompt again. It
does not pass account credentials through the helper, staging, or target JSON.
Ordinary updates and unattended deployments do not prompt for an account.

Update:

```bash
sudo noquitlingo update ./release-manifest.json \
  --image-archive ./noquitlingo-images-v0.3.0-linux-amd64.tar.gz
```

When exact images already exist or manifest refs are pullable, omit
`--image-archive`. `noquitlingo` verifies image ID and platform, pulling a missing ref
when possible.

The target Release must have a higher SemVer. For an ordinary update, the
helper checks the active Runtime after installation. The public Runtime can
choose [blue/green](#backend-bluegreen-updates) without interrupting traffic.
The helper first runs `update` without `--yes`. If maintenance is needed, the
CLI returns exit code `4` before interrupting traffic. Only after approval and
a fresh check of the source Release, schema and PostgreSQL image does the helper
retry with `--yes`. Declining, closing stdin or using `--non-interactive` stops
that maintenance update. `--blue-green` never falls back to maintenance.

Only legacy previews before `2.5.11` needed confirmation before choosing a
strategy. That preview cutoff does not apply to the public `1.x` line. Direct
`noquitlingo update --yes` records operator approval for scripts on the host.

A same-schema maintenance update switches the descriptor and recreates
application services, retires the old container scheduler, and refreshes host
cron. PostgreSQL keeps running. A maintenance update that changes the schema
stops writers, creates a verified safety backup, upgrades to the exact target
revision, starts application services, and exits maintenance after health passes.
The backup keeps the source Release and Alembic identity, while its manifest is
validated by the target App image so a newly installed Runtime can introduce a
backward-compatible backup-manifest schema during the same update.

If an ordinary maintenance update began with ingress open and fails before a
schema-changing upgrade succeeds, the Runtime tries to recover the source
Release. Recovery verifies the source Alembic revision
and, after a failed migration, checks that writer containers and database clients
have stopped. It restores the Release links, starts the source services, and
checks readiness, image identities, and ingress. The failed update still exits
with an error. The candidate descriptor and any completed safety backup remain
available. Follow [Failed Update](self-host-recovery.md#failed-update) if
maintenance remains enabled.

`install` is only for an empty host. It writes `shared/.env` once, records the
PostgreSQL ref and image ID in `shared/runtime.env`, initializes PostgreSQL and
required extensions, migrates to the exact Release revision, and selects the
first `current` Release. An existing installation must use `update`.

### Hold Ingress For An Offline Content Cutover

To keep ingress closed and managed writers stopped after Release selection
and any required schema migration, use both flags:

```bash
sudo noquitlingo update ./release-manifest.json \
  --image-archive ./noquitlingo-images-v0.3.0-linux-amd64.tar.gz \
  --keep-maintenance --defer-start
# Perform the authorized offline work and independent data gates with writers stopped.
sudo noquitlingo resume
```

`--keep-maintenance` alone enables maintenance before switching
Releases, including same-revision updates. It still starts the target application
services, checks internal health, and performs normal Release/image cleanup while
keeping `shared/maintenance/enabled` present. It holds ingress, not background
writers; stopping App after that update cannot prevent its startup/background work.

`--defer-start` requires `--keep-maintenance`. It stops and verifies managed writers
before selecting the target even for same-revision updates, which still create no
deployment backup or schema migration. Different-revision updates retain the normal
verified safety backup and exact-target migration through the migrator role.
Successful deferred update returns after selection/migrations, before application
startup, all health gates, and Release/image cleanup. Maintenance stays enabled;
managed writers stay stopped. This is a staged handoff, not a healthy or completed
deployment. It neither performs the operator's offline work nor validates its data.
Stop any operator-managed/external writers before the update and keep them stopped
through the independent data gates. No new persistent startup-blocking marker is
created; do not start services prematurely.

Older Release descriptors and App/Gateway tags are retained, including those no
longer named by `current` or `previous`. Resume does not prune them either. This is
not a permanent retention policy: a later ordinary update or `noquitlingo cleanup` still
removes Releases outside `current`/`previous` and their tags. Do not run those commands
while the retained artifacts are required.

Only after the offline migration and independent data gates pass, run `noquitlingo
resume` with no arguments. It holds the lifecycle lock, enables maintenance before
service checks, validates the selected `current` Release, and starts application
services if needed. The existing complete health gate then checks internal health,
removes maintenance for ingress/Web-root verification, and re-enables it if that
verification fails. Internal/startup failures leave maintenance enabled. Resume
does not upgrade or restore SQL, switch `current`/`previous`, clean archives or
Releases, or invoke recovery. It is not a failed-migration repair command.

## Rollback And Restore

```bash
sudo noquitlingo rollback --dry-run
sudo noquitlingo rollback
sudo noquitlingo backup
sudo noquitlingo restore <backup.sql.gz>
```

Rollback uses only local `previous` and keeps the current PostgreSQL version.
If the previous App matches the active schema or has a recorded online expansion
that proves compatibility, rollback keeps the schema and all its data. With an
online expansion, healthy ingress and the same Gateway, it uses blue/green
cutover and drain. Status shows the App's declared Alembic revision and the actual
compatible revision separately.

For other cross-revision rollbacks, the CLI creates a safety backup and runs
Alembic downgrade before swapping Releases. The downgrade may remove data
introduced by the newer Release. The verified backup preserves the newer state
for explicit recovery.

If restore needs a cleaned Release, provide its descriptor and optional image
archive:

```bash
sudo noquitlingo restore <backup.sql.gz> \
  --release <release-manifest.json> \
  --image-archive <images.tar.gz>
```

Set `BACKUP_INCLUDE_CONTENT=false` in the operator-owned `shared/.env` to omit
managed content from update safety backups, manual backups and scheduled
backups. They still capture and verify PostgreSQL SQL and Podcast Clips, but
leave local books and S3 objects in place. This avoids downloading S3 books
just to update the application. This backup depends on the original content storage;
it is not an independent offline recovery set. The default remains `true`.
The newest verified complete backup is retained even when newer SQL/Clip-only
backups exist. By default, SQL/Clip-only restore requires `--database-only` and
leaves App blocked; it never silently claims that content has been restored.

For same-host recovery, `noquitlingo restore <v2-backup.sql.gz> --retain-content`
attests that the original local content, S3 objects, storage configuration and
credentials remain available and unchanged, even when used with `--yes`.
This mode depends on that external storage and access, does not verify
retained bytes or copy S3 files, and is not independent/offline recovery. It is
v2-only, mutually exclusive with `--database-only`, and refuses an existing
`shared/local-recovery` marker before destructive operations. It retains normal
SQL/Clip validation, Release/revision, PostgreSQL-major, mount and role checks,
and the maintenance/stopped-writer/safety-backup sequence. Safety backup scope
still follows `BACKUP_INCLUDE_CONTENT`; keep `false` for SQL/Clip-only capture.

Retained-content restore leaves managed bindings and S3 configuration intact.
It sets only `shared/recovery-incomplete`, clears that gate after SQL revision,
Clip restoration, role provisioning, mount and quiescence checks, then starts
App/dictionary and checks health while holding maintenance. Verify authenticated
learning/content/audio flows before normal `noquitlingo resume`. An incomplete retry
without a local-recovery marker uses the normal forensic backup path; retry the
original v2 input with `--retain-content`, not manual marker removal. See
[Retained-content recovery](self-host-recovery.md#retained-content-recovery).

A complete backup includes a PostgreSQL plain-SQL gzip, SQL manifest, clip
archive and adjacent `.sql.gz.content/` directory. The version 3 manifest binds
SQL SHA-256, Release and revision to the content manifest, which records the full
managed inventory, required object bytes and allowlisted legacy/upload files.
Only a verified complete capture receives the completion marker. Source-path,
capacity, unsettled-publication and unsupported PostgreSQL large-object checks
run before the dump. Keep `BACKUP_ROOT` outside all application/cache/resource mounts.

Complete restore verifies all required bytes before replacing SQL, requires the
same PostgreSQL major, creates a pre-restore safety backup, imports with stop-on-error
semantics, and selects the exact recorded Release. It stages content without a
long-running database transaction, then checks the imported inventory, rebinds
all managed rows to local storage and activates the directory inside the final
database transaction.
SQL/update/commit failure preserves or restores prior files and leaves startup
blocked. The persistent local-recovery marker makes later environment rendering
force local storage and clear original S3 settings. Source `.env` is preserved.

Complete restore starts App/dictionary for acceptance and keeps maintenance
enabled. Verify ordinary authenticated login, retained learning state, content
reads and audio Range access before `noquitlingo resume`. Version 1/2 SQL/clip inputs
require `--database-only` unless using the explicit v2 retained-content mode above.
Database-only restore leaves App stopped and both incomplete/local-recovery markers
present. A retry from incomplete recovery preserves raw forensic SQL without a
recovery manifest, including when the interrupted database has no Alembic table.
If the database itself is absent, the CLI reports that no forensic SQL is available
and continues recreating it from the verified restore input.
Retry the verified input with its original restore mode. Restore does not upgrade
to the newest Release.

[Online PostgreSQL backup and physical recovery exports](postgres-online-backup.md)
are optional. Enabling this mode changes the scheduled command to
`noquitlingo pgbackrest backup --scheduled`, which keeps App running. It also adds a
five-minute observational health check. The repository configuration is mounted
only into PostgreSQL and offline tools. Manual SQL/content safety backups and
existing recovery gates retain the behavior described below.

By default, host cron runs `noquitlingo backup --scheduled` under the same
lifecycle lock as manual backup. Keep cron running on the host.
The CLI writes a root-owned entry under `/etc/cron.d` when starting
application services; `BACKUP_SCHEDULE` defaults to `0 2 * * *` (host timezone),
accepts five numeric cron fields, and may be `disabled`. Configure the host
scheduler's timezone explicitly when UTC is required. `BACKUP_RETENTION_DAYS`
remains 14 by default. The old container scheduler is stopped and is no longer
started; the `backup-cron` service is an explicit one-shot backup tool.

Manual and default scheduled SQL/content backups enter maintenance under the lifecycle lock, stop
known App/dictionary/legacy scheduler services, and verify their containers are
stopped. A stop/inspection failure aborts before any backup and keeps maintenance
enabled. The database check rejects other client connections; operators must
also stop external writers, since the host lock cannot govern other machines.
Safety backups during update/rollback/restore reuse the already-held lock and
stopped writers. `pg_dump` has a five-second lock acquisition budget.

A successful standalone backup restarts only services that were previously
running and restores the previous maintenance marker. An installation already
held in maintenance remains there. Failure leaves writers stopped and maintenance
enabled for diagnosis; it does not silently resume after a partial backup.
The locking/quiescence boundary spans SQL and content export. Operators must
stop external writers for the entire capture; independent read-only snapshots
from different instants must not be described as a coordinated live backup.

### Managed upload backup boundary

Authenticated learning-content imports persist ownership/status/session rows and
canonical bytes under `shared/data/app/content/library/{books,audiobooks}/managed-uploads`.
Complete backup includes these files plus `downloads`, `cache`, `staging`, `review`
and `book-archive`, including pending upload files. It exports required managed
local/S3 objects and retains all source rows in the private inventory. It refuses
private-key paths, symlinks and unknown content roots before archive reads.
Non-required retired/deleted rows also lose source S3 bindings during complete
restore so startup collection cannot reach the original store. Retained-content
restore intentionally keeps those bindings and depends on the original store.

After restore, verify upload status, Reading reads, authenticated audiobook
catalog/player reads, signed media access and an audio Range request before
reopening traffic. Configuration and API operations are documented in
`docs/playbooks/content-upload.md`.

## Health And Maintenance

A successful install, ordinary update, resume or rollback verifies:

- PostgreSQL, dictionary-service, App, and Gateway container health;
- App, Gateway, and PostgreSQL container image IDs against selected metadata;
- observed Alembic revision against the selected Release;
- App database readiness and dictionary-service reachability;
- Gateway configuration with `nginx -t`;
- configured HTTP or HTTPS `/health` through Gateway;
- the built Web root.

`shared/maintenance/enabled` is mounted into Gateway. Database-changing
operations create it before stopping writers; public traffic receives HTTP 503
with `Retry-After`. A failed database operation deliberately leaves it enabled.
Default same-revision update and rollback do not proactively enter maintenance
because they do not mutate the database. If their final ingress or Web-root check
fails, the health gate enables maintenance as a fail-closed response. Updates with
`--keep-maintenance` alone deliberately stop after internal health; ingress and
Web-root verification are deferred to explicit `noquitlingo resume` after operator-owned
data gates. Adding `--defer-start` skips application startup and all health gates;
only normal resume performs them after the stopped-writer data gates pass.
Complete and retained-content restore verify App and dictionary readiness
while maintenance stays enabled; business acceptance and the full health/ingress
gate run before `noquitlingo resume` reopens traffic. An incomplete content recovery
blocks resume.

Mutating lifecycle commands and `noquitlingo compose` hold one exclusive host lock.
A concurrent invocation cannot change lifecycle state; `noquitlingo status` and
`noquitlingo version` remain available for observation.

`noquitlingo status --json` reports selected Releases, source dirty state, Runtime
version, maintenance, expected and observed image identities, expected and
observed Alembic revision, PostgreSQL version, ingress health, latest complete
backup, and Compose service state without exposing secrets.

## Verification

Focused cross-platform contracts:

```bash
uv run pytest \
  tests/test_self_host_metadata_cli.py \
  tests/test_self_host_docker.py \
  tests/test_self_host_postgres_observability_config.py \
  tests/test_local_self_host_artifact_cleanup.py \
  tests/test_self_host_release_builder.py \
  tests/test_self_host_release_bundle.py \
  tests/test_self_host_public_downloads.py \
  tests/test_self_host_runtime_installer.py -q
uv run ruff check \
  scripts/build_self_host_downloads.py \
  scripts/promote_self_host_release.py \
  scripts/self_host_docker.py \
  scripts/self_host_migration_gate.py \
  scripts/self_host_migration_rehearsal.py \
  scripts/self_host_metadata.py \
  scripts/cleanup_local_self_host_artifacts.py \
  tests/test_self_host_docker.py \
  tests/test_self_host_metadata_cli.py \
  tests/test_local_self_host_artifact_cleanup.py \
  tests/test_self_host_postgres_observability_config.py \
  tests/test_self_host_release_builder.py \
  tests/test_self_host_release_bundle.py \
  tests/test_self_host_rollback_script.py \
  tests/test_self_host_runtime_installer.py
docker run --rm -v "${PWD}/deploy/self-host:/mnt/deploy/self-host:ro" -w /mnt koalaman/shellcheck:stable \
  -x deploy/self-host/noquitlingo deploy/self-host/install-runtime.sh \
  deploy/self-host/scripts/backup.sh
```

Run lifecycle tests on Linux:

```bash
python3 -m pytest --noconftest \
  tests/test_self_host_guided_install.py \
  tests/test_self_host_public_downloads.py \
  tests/test_self_host_rollback_script.py \
  tests/test_self_host_lifecycle_lock.py \
  tests/test_self_host_runtime_installer.py -q
```

When the builder or Docker image composition changes, also build a real
candidate descriptor, validate its manifest/bootstrap pair, decompress and
`docker load` its final archive, and compare the loaded image IDs with the
manifest. Verify the final artifact rather than an earlier candidate.

When first install, restore, HTTPS, protected mounts, or host layout changes,
run a clean disposable Linux-host lifecycle check covering install, update,
rollback, restore, maintenance HTTP 503, health, and protected-path sentinels.
Architecture-specific image/runtime changes also require starting every service
on the target architecture, either natively or through reviewed emulation.

These are pre-release verification gates. Ordinary internal deployment does not
run a DIND fresh-install smoke or a duplicate remote dry-run.

## Production Logs

App backend logs are JSON records on stdout and are queried with
`noquitlingo compose logs`; production does not use or mount `logs/unified.log`.
Every service uses Docker's `json-file` driver with bounded rotation. Defaults
are 20 MiB per file and 10 files per container, configurable through
`CONTAINER_LOG_MAX_SIZE` and `CONTAINER_LOG_MAX_FILES` in `shared/.env`.
Changing either value requires `noquitlingo compose up` so containers are recreated.
See `docs/playbooks/log-bridge.md` for request-ID correlation, structured error
events, and privacy rules.

## Protected Data

| Data                | Default path                                                         | Lifecycle rule                                       |
| ------------------- | -------------------------------------------------------------------- | ---------------------------------------------------- |
| Host Runtime        | `runtimes/<runtime-version>`                                         | immutable; App cleanup does not remove it            |
| User config         | `shared/.env`                                                        | written once by install; never sourced as shell code |
| PostgreSQL identity | `shared/runtime.env`                                                 | atomically CLI-managed ref and image ID              |
| Compose override    | `shared/compose.override.yml`                                        | always preserved and merged                          |
| App files           | `shared/data/app`                                                    | preserved except explicit complete content restore   |
| Managed uploads     | `shared/data/app/content/library/{books,audiobooks}/managed-uploads` | durable; included in complete SQL/content backup     |
| PostgreSQL files    | `shared/data/postgres`                                               | PostgreSQL and explicit restore only                 |
| Resources           | `shared/data/resources`                                              | read-only application mount                          |
| Dictionaries        | `shared/data/dictionary-artifacts`                                   | read-only dictionary-service mount                   |
| TLS                 | configured `TLS_CERTS_PATH`                                          | read-only Gateway mount                              |
| ACME challenges     | `<DATA_ROOT>/acme`                                                   | disposable HTTP-01 webroot                           |
| Podcast cache       | `shared/cache/podcast`                                               | preserved but disposable                             |
| Complete backups    | `shared/backups`                                                     | SQL, manifests and content; newest complete retained |

Lifecycle code must not source or rewrite user configuration after install,
delete volumes, run global Docker prune, or remove protected shared data.
An explicit complete restore replaces the active content tree with verified
backup content and preserves its previous directory beside it; it does not
replace unrelated App files. Complete backups include the supported App content
tree. Other App files, host
configuration, resources, dictionaries, TLS data and Gateway podcast cache follow
the operator's host backup policy. Retention never removes the newest complete
backup solely because it has expired, and does not prune when none is complete.
Never copy a live PostgreSQL data directory as an ordinary filesystem backup.

`noquitlingo cleanup` removes only incomplete Release staging, expired complete
backup pairs, and App Releases other than `current` and `previous` with their
App/Gateway tags. It does not remove installed Runtime versions or protected
data.

## HTTPS And Services

`USE_HTTPS=true` adds the HTTPS Compose overlay. Gateway owns TLS termination
and HTTP redirect; App remains HTTP-only on the private network. Mount the full
certificate tree so Let's Encrypt `live/` symlinks remain valid. Direct IPv4
HTTPS requires a trusted certificate whose subject alternative name contains
the IP address and frequent renewal for short-lived certificates.

The command-level domain and public-IP certificate procedures live in the
[Single-host Runtime operator guide](../../deploy/self-host/README.md#https).
Dictionary artifact rules live in
[Dictionary Runtime](dictionary-runtime.md), and remote transcription routing
lives in
[Podcast Transcription Deployment Modes](podcast-transcription-deployment-modes.md).
