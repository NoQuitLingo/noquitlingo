# NoQuitLingo Single-host Runtime

NoQuitLingo runs on one Linux Docker Compose host. App Releases are described by
small manifests; App and Gateway images arrive either through a local Docker
archive or a registry. PostgreSQL and protected data remain host-owned runtime
state.

Supported hosts are `linux/amd64` and `linux/arm64`. The host needs Bash, Docker
Engine, Docker Compose 2.30 or newer, `cmp`, `gzip`, `realpath`, `sort`, `tar`, and `flock`.
Backend blue/green deployment additionally requires Python 3.10 or newer on the
host. Source code, Git, Node.js, `uv`, and pnpm are not needed on the host.

For a published release, [choose Docker Compose or the guided installer](../../README.md#run-your-own-server).
The [stable self-host release](https://github.com/NoQuitLingo/noquitlingo/releases/tag/v1.0.3)
provides both downloads and `SHA256SUMS`. `install-public.sh` in the source tree
is a packaging template, not the installer.

## Build a local release

Start with a trusted Git checkout of this repository. On a build machine
matching the server architecture, use PowerShell
7.2 or newer, `uv`, and Docker with Buildx and Linux containers. From the
repository root, build your first release:

```powershell
pwsh -File ./scripts/build-self-host-release.ps1 -Version v0.2.0 -Platform linux/amd64 -InitialBaseline
```

`v0.2.0` is an example local version, not a download. For ARM64, use
`linux/arm64` in the command and `linux-arm64` in the paths below.
Securely copy these two directories into a private working directory on the
Linux host, naming the copies `runtime/` and `release/`:

- `deploy/self-host/` → `runtime/` (include hidden files).
- `dist/self-host/noquitlingo-self-host-v0.2.0-linux-amd64/` → `release/`.
  Keep `release-manifest.json`, `release-bootstrap.env`, and `images/` together.

## Install Runtime

Review the copied Runtime files, then run these commands from the Runtime
directory (`runtime/` in the example):

```bash
sudo bash ./install-runtime.sh .
noquitlingo version
```

The installer stores the versioned Runtime under
`/opt/noquitlingo/runtimes/`, selects it through `active-runtime`, and installs
`/usr/local/bin/noquitlingo` as a symlink. App updates do not replace the Runtime.
Runtime versions are immutable: the installer refuses changed files under an
existing version and never replaces a newer active Runtime with an older one.

The first public `1.0.0` Release and Runtime are for a clean host. Do not use
this bundle as an in-place upgrade for a pre-release installation, or remove
existing Runtime or data directories to force the install.

## First Install

**For a local build, follow the [manual install steps](#manual-offline-and-unattended-installs).**
The source Runtime does not configure a signed release source. Without one,
`install` and `update` both require a local release.

### Guided install with a signed release source

Only if your Runtime already has a signed stable release source, run this in a
terminal on the Linux Docker host:

```bash
sudo noquitlingo install
```

Choose a public domain or IPv4 address. For IPv4, NoQuitLingo looks up the host’s
likely public address with ipify; confirm it or enter the address clients use.
Choose one HTTPS setup:

- **Automatic certificate:** Requires Certbot, `timeout`, a running host cron
  daemon that reads `/etc/cron.d`, and public TCP 80 for HTTP-01 validation and
  renewal. The root cron job must reach the same Docker Engine as setup. Public
  IPv4 requires Certbot 5.4 or newer. If TCP 80 is occupied,
  configure the existing service to serve `/.well-known/acme-challenge/` from
  the directory NoQuitLingo prints, or choose another option. NoQuitLingo never stops
  or edits that service. If host-wide Certbot settings can affect issuance or
  renewal, use your existing certificate or proxy instead.
- **Certificate files:** Provide a trusted full chain and its unencrypted
  private key. The certificate must cover the chosen domain or IPv4 address and
  be trusted by your client devices. NoQuitLingo stores a private copy.
- **Existing HTTPS reverse proxy (domain only):** Requires Docker Engine 28 or
  newer. Route the hostname to the `http://127.0.0.1:<port>` destination NoQuitLingo
  prints. Forward all paths and WebSocket upgrades. Your host proxy owns TLS;
  NoQuitLingo does not edit or reload its configuration.

For either direct HTTPS option, enter a free TCP port or press Enter to choose a
random free port in `20000–29999`. Automatic HTTPS reserves TCP 80 for certificate
validation, so choose a different HTTPS port. NoQuitLingo publishes only the chosen
port and saves it in `shared/.env`. Allow or forward it yourself if needed.

Guided setup also needs `curl`, OpenSSL, and `ss`. It never changes firewall or
router settings or offers public HTTP instead of HTTPS. After NoQuitLingo checks TLS
and verifies that the URL reaches this installation, copy the printed
**Server address** (including any port). Use **Connect to my server** on desktop
or **Sign-in options → Self-hosted server** on Android or iPhone. The installer
checks from the server itself; verify access from the network your clients use.

If connection verification is pending, correct the DNS, TLS, or proxy route,
then run `sudo noquitlingo install` again. It retries the connection check without
recreating services, regenerating secrets, or selecting another port. A failure
before the local stack is healthy is not a pending connection; if App setup has
already written configuration, inspect `noquitlingo status` and the service logs
rather than starting over. For stable releases, continue to use
`sudo noquitlingo update` without arguments.

### First administrator

After the checks pass, enter your admin email, then enter and confirm a new
password. The password stays hidden. Sign in with those credentials right away:
email verification is off by default. If you enabled it in your configuration,
use an inbox you can access. Public registration can stay closed.

Press Enter at the email prompt to skip. If you skipped setup or installed
without a terminal, run this on the server:

```bash
sudo noquitlingo setup-admin
```

Setup never changes an existing account or adds a second administrator.
Regular updates do not prompt for credentials.

### Manual, offline, and unattended installs

Explicit `--env-file` and local Release installs skip the HTTPS wizard but still
offer first-admin setup in a terminal. A non-interactive bare install of a
signed Release retains the loopback-only HTTP configuration for automation.
From the copied `runtime/` directory, prepare a private configuration file:

```bash
umask 077
cp .env.example noquitlingo.env
```

Before installing, edit `noquitlingo.env`: replace `DB_PASSWORD` and `SECRET_KEY`
with distinct random values and check the absolute data paths. For
[manual HTTPS](#https), enter the certificate and origin settings here. The
installer copies this file to `shared/.env`.

Speech synthesis uses the zero-key Edge provider by default and therefore
needs outbound internet access. Operators may select `deepgram`, an explicitly
reachable `worker`, or `disabled` in `noquitlingo.env`. The template explains which
adjacent values belong to each choice; the full provider contract is documented
in `docs/playbooks/voice-integrations.md` in the source repository.

For a new install or update, use a `single-host-v1` Release with a minimum
NoQuitLingo Runtime version. Older descriptors are not install candidates.
An explicit restore can still use the matching descriptor for its backup.

From the same `runtime/` directory, install the [local build](#build-a-local-release)
and check its status:

```bash
sudo noquitlingo install ../release/release-manifest.json \
  --image-archive ../release/images/noquitlingo-images-v0.2.0-linux-amd64.tar.gz \
  --env-file ./noquitlingo.env
sudo noquitlingo status
```

If all manifest image refs are available from a registry, omit
`--image-archive`. `noquitlingo` pulls only missing images and verifies their exact
image IDs and platform.

## AI setup

Reading, podcasts, audiobooks and vocabulary review work without AI API keys.
Runtime `1.0.19` and newer show optional setup examples after the first
interactive install, even if you skip admin creation. To see them again:

```bash
sudo noquitlingo guide
```

The guide works offline, without Docker or a running App. It does not read
or change your `.env`. Cloud providers may charge for usage.

To configure a service, run `sudoedit /opt/noquitlingo/shared/.env` or use the
custom path printed by the guide. Edit existing entries rather than adding
duplicates. On older installations, copy only the missing settings from the
[template](.env.example); do not replace the whole file.

- **Text AI** explains words and sentences and answers follow-up questions.
  Set `LLM_PRIMARY_BASE_URL` (without `/chat/completions`), `LLM_PRIMARY_API_KEY`
  and `LLM_PRIMARY_MODEL` together. Use OpenAI, DeepSeek, Qwen or another
  [Chat Completions endpoint](../../docs/playbooks/environment-configuration.md#unified-llm-endpoints-and-fallback).
  A partial configuration prevents startup. Leave all three blank to skip it.
- **Live Assistant** supports real-time voice conversations. Set the keys for
  the providers you choose and list their models in `LIVE_ASSISTANT_ENABLED_MODELS`:
  `gpt-realtime-2.1-mini` with `OPENAI_API_KEY`, `gemini-4-live` with
  `GEMINI_API_KEY`, or `gpt-realtime-2.1-mini,gemini-4-live` with both keys.
  An empty list disables calls. Text AI credentials do not enable voice calls.
  See [Live Assistant](../../docs/playbooks/environment-configuration.md#live-assistant-beta-v2)
  for GPT-Live's additional model requirements.
- **[Speech Recognition](#speech-recognition)** covers Podcast Clip (the last
  15 seconds of playback), full-episode transcription, live captions, subtitle
  alignment and dictation. You can assign different features to different
  providers. Asking questions about a Clip also requires Text AI.

After editing, recreate just the App. A restart does not reload the file.

```bash
sudo noquitlingo compose up -d --no-build --no-deps --force-recreate app
sudo noquitlingo status
```

Review **Settings → AI permissions** in the client. For live conversations,
also enable **Settings → Beta features → Live Assistant**. If a feature is
missing, check its required settings and model access. A healthy App does
not confirm your provider's permissions or quota.

## Runtime Layout

```text
/opt/noquitlingo/
  active-runtime -> runtimes/<runtime-version>
  runtimes/
  connection/                    # guided TLS and pending connection state
  acme-challenge/                 # guided HTTP-01 webroot, if used
  current -> releases/v0.2.0
  previous -> releases/v0.1.0
  releases/
    v0.2.0/
      release-manifest.json
      release-bootstrap.env
  shared/
    .env
    runtime.env
    compose.override.yml
    maintenance/
    data/{app,postgres,resources,dictionary-artifacts,tls,acme}/
    cache/podcast/
    backups/
```

`shared/.env` is written once at install and remains user-owned.
`shared/runtime.env` is CLI-owned and stores the active PostgreSQL ref plus its
expected immutable image ID.
`shared/service-envs/` contains CLI-generated, root-readable per-service database
credentials. App receives only backend settings and the DML runtime identity;
`DB_USER`/`DB_PASSWORD` remain bootstrap/restore administrator inputs. One-shot
`migrator` and `db-admin` services provision schema ownership/grants and run exact
Alembic targets without giving App those credentials. Preserve this generated
directory together with host configuration. Runtime, migration and backup roles
have separate durable statement/lock/idle transaction budgets.
Release descriptors never contain secrets or persistent data.

`current` is the selected App Release. `previous` is its only rollback target
and is absent after first install. Lifecycle commands never replace or delete
user configuration, App files, dictionaries, resources, TLS files, PostgreSQL
data, podcast cache, or backups. App updates also leave installed Runtime
versions in place.

## Update

### Guided updates

Run `sudo noquitlingo update` for routine App updates. This leaves your Runtime
unchanged. Check its version with `noquitlingo version`.

**Did you use an older guided installer (including v1.0.1 or v1.0.2)?** When
the installer below includes Runtime `1.0.35` or later, refresh your Runtime
once to find server updates independently of GitHub’s **Latest** label.
The v1.0.2 installer can move v1.0.1 installations to GitHub Releases, but
still relies on **Latest**.

[Back up your data](#rollback-backup-and-restore) and download a fresh copy
of the installer. Check its hash against `SHA256SUMS` from the same release
and review the script before running it:

```bash
curl -fLo noquitlingo-install.sh https://github.com/NoQuitLingo/noquitlingo/releases/download/v1.0.3/noquitlingo-install.sh
# After verification:
sudo bash ./noquitlingo-install.sh && sudo noquitlingo update
```

Do not rerun `sudo noquitlingo install` or delete your installation. Repeat
the refresh only if a later release requires a newer Runtime. These steps do
not apply to standalone Compose or offline installs.

For the official release source, Runtime `1.0.35` and later read the approved
server tag as plain text from `deploy/self-host/stable-version` on `main` via
GitHub Raw. The CLI fetches the `stable` index from that exact tag, verifies
its signature with the same trusted public key, and requires the signed tag
to match the approved tag. It then downloads your platform’s archive from
that tag and checks its SHA-256 hash against the signed index. If any step
fails, the update stops without falling back to **Latest** or another source.

### Managed deployment helper

After adopting a deployment-protocol-1 App/Gateway baseline, compatible
backend-only updates keep the Gateway running and reload its destination.
Copy `deploy/deployment-targets.example.json` to a private file outside Git,
then configure your SSH target and staging directory. SSH keys remain in
OpenSSH; target JSON does not store passwords. The local deployment Skill
supplies its own Git-ignored configuration when used as the entrypoint.
`--target` selects a configured target or alias; otherwise `default_target` is
used. See [adding deployment targets](../../docs/playbooks/self-host-release.md#deployment-targets)
for fields, SSH/sudo setup and validation. This helper updates an existing
PostgreSQL 17 installation and currently supports `linux/amd64`; initialize a
fresh host with [First Install](#first-install) before using it.

If the server has no administrator, add `--setup-admin` to a full or backend-only
deployment to open [first-admin setup](#first-administrator) over SSH after the
deployment succeeds. This requires an interactive terminal.

```bash
# In the source checkout; builds backend and reuses the current Gateway/Web:
uv run python scripts/deploy_prod.py --config /private/deployment.json --target production --blue-green
# If old connections or jobs outlive the observation timeout, use the same target:
uv run python scripts/deploy_prod.py --config /private/deployment.json --target production --drain --drain-timeout 900
```

On the host use `noquitlingo update ... --blue-green [--drain-timeout 300]` and
`noquitlingo drain [--timeout 900]`. A timeout retains both Apps with new traffic
on the new instance; it does not force-stop old work. `noquitlingo status --json`
includes the unfinished deployment. The default observation timeout is 300
seconds. There is no background watcher or automatic retry after the command
exits; run `--drain` on the same target to continue checking and stop the old App
once safe. Schema/Gateway changes use maintenance.
The default additional-memory admission budget is 1024 MiB available; tune
`BLUE_GREEN_MIN_AVAILABLE_MB` from actual startup measurements. Blue/green
requires both Apps to share the same local persistent mounts. See
[the release playbook](../../docs/playbooks/self-host-release.md#backend-bluegreen-updates)
for recovery and compatibility constraints.

### Update from a local release

Repeat the [build](#build-a-local-release) with a higher version (for example,
`v0.3.0`) and replace `-InitialBaseline` with `-PreviousManifest` followed by the
path to the currently installed release’s manifest. If `runtime-version` has
increased, [install the new Runtime](#install-runtime) first. Transfer the new
release directory and run this from inside it on the server:

```bash
sudo noquitlingo update ./release-manifest.json \
  --image-archive ./images/noquitlingo-images-v0.3.0-linux-amd64.tar.gz
```

With registry images or already loaded images:

```bash
sudo noquitlingo update ./release-manifest.json
```

Update accepts only a greater SemVer. Eligible updates use blue/green when the
Gateway is unchanged and any new Alembic revisions declare `online_expand = True`.
The old App serves while the host expands the PostgreSQL schema. Add
`--blue-green` to require this strategy.

Other updates require confirmation before entering maintenance. Direct host
automation can record approval with `--yes`. Schema-changing maintenance updates
stop writers and take a verified backup before upgrading. Maintenance ends after
the health checks pass. See the
[release playbook](../../docs/playbooks/self-host-release.md#install-and-update).

### Keep Maintenance Until An Offline Migration Is Complete

Use both flags to keep ingress closed and managed writers stopped after Release
selection and any required schema migration:

```bash
sudo noquitlingo update ./release-manifest.json \
  --image-archive ./noquitlingo-images-v0.3.0-linux-amd64.tar.gz \
  --keep-maintenance --defer-start
# Complete the authorized offline work and independent data gates with writers stopped.
sudo noquitlingo resume
```

`--keep-maintenance` alone holds public ingress closed but still
starts target services, verifies internal health and performs normal Release/image
cleanup. Maintenance blocks public traffic, **not background writers**; stopping
App afterward does not prevent its startup/background work.

`--defer-start` requires `--keep-maintenance` and is rejected without it before
update preparation. Managed writers are stopped and verified before target selection,
including same-revision updates. Normal schema-change safety backups and exact-target
migrations through the migrator role are unchanged; same-revision updates still do
not create a deployment backup or run migrations. Success then returns **before**
application startup, health checks and Release/image cleanup. Maintenance remains
held and managed writers remain stopped; this reports a staged/deferred Release,
not a healthy or fully deployed application. No new persistent startup block is
created, so do not start services before the data gates pass.

Stop any additional operator-managed/external writers before the update and keep
them stopped during offline work. The command does not perform or validate that
work. Older Release descriptors and App/Gateway tags remain available, even outside
`current`/`previous`; resume also leaves them intact. A later ordinary update or
`noquitlingo cleanup` can still prune them, so avoid those commands while the artifacts
are required. Omit both flags to retain ordinary update behavior.

For offline work that does **not** need a Release change, public Runtime 1.0.14+
offers `sudo noquitlingo backup --defer-start --yes`. It performs the normal verified
manual backup, keeps ingress in maintenance and leaves managed writers stopped.
It cannot be combined with `--scheduled`. Check the reported backup and the
stopped state, finish and verify the offline work, then use `sudo noquitlingo resume`.
Do not resume after a failed migration until the database and selected Release
are known to be compatible. The handoff is not a lock across commands: prevent
other lifecycle operations and stop external writers throughout the window.

`noquitlingo resume` accepts no arguments and holds the normal lifecycle lock. It enables
maintenance before service checks, validates `current`, starts the application
services if needed, and runs the complete health gate. Internal/startup failure
leaves maintenance enabled; ingress/Web-root failure re-enables it. Only successful
internal and ingress checks leave traffic open. Resume never migrates or restores
SQL, changes `current`/`previous`, removes archives or Releases, or invokes recovery.
It cannot repair a failed schema migration.

## Rollback, Backup, And Restore

`noquitlingo pgbackrest` offers optional online PostgreSQL backups and
point-in-time recovery exports. See the
[online backup runbook](../../docs/playbooks/postgres-online-backup.md) for image
preparation, separate repository credentials, passphrase escrow, enablement and
isolated replay. When enabled, the schedule uses online database-only backups;
manual and lifecycle SQL/content safety backups remain available.

By default, host cron schedules complete SQL/content backups under the same
exclusive lifecycle lock as manual `noquitlingo backup`. Keep host cron running.
`BACKUP_SCHEDULE` uses host time and five numeric cron fields, defaults to
`0 2 * * *`, and accepts `disabled`. The CLI maintains a root entry under
`/etc/cron.d`; the old `backup-cron` container is now a one-shot tool.

Manual and default scheduled SQL/content backups enter maintenance, stop and verify writers, and reject other
database clients before dumping. Stop any external writers as well. Success
restores only previously running App/dictionary services and the previous
maintenance state. Failure keeps maintenance enabled and writers stopped; inspect
the error before running `noquitlingo resume`. Backup validates source paths and
capacity, captures SQL, managed local/S3 objects and the legacy content/upload
tree, then publishes a version 3 manifest after independent hash checks. An
interrupted export leaves a partial SQL/clip artifact; it never counts as complete.
Keep `BACKUP_ROOT` separate from application, cache, resource and dictionary mounts.

```bash
sudo noquitlingo rollback --dry-run
sudo noquitlingo rollback
sudo noquitlingo backup
sudo noquitlingo restore <backup.sql.gz>
```

Rollback targets only local `previous` and keeps the PostgreSQL version. A
same-revision rollback or a rollback after a recorded compatible online expansion
switches Apps while keeping the active schema and data. Other cross-revision
rollbacks create a safety backup and run Alembic downgrade.

If restore needs a Release that cleanup removed:

```bash
sudo noquitlingo restore <backup.sql.gz> \
  --release <matching-release-manifest.json> \
  --image-archive <matching-images.tar.gz>
```

Each backup binds its SQL hash, database, Release, Alembic revision and PostgreSQL
version to verified managed-object bytes and the legacy `library`, `downloads`,
`cache`, `staging`, `review` and `book-archive` content trees. The content manifest
also retains logical object identities and source receipts as private recovery
metadata. Keep all adjacent files together:

```text
lumoralingo-<UTC timestamp>-<label>.sql.gz
lumoralingo-<UTC timestamp>-<label>.sql.gz.manifest.json
lumoralingo-<UTC timestamp>-<label>.sql.gz.podcast-clips.tar.gz
lumoralingo-<UTC timestamp>-<label>.sql.gz.content/
```

The default schedule is 02:00 in the host timezone with 14-day retention. Configure
`BACKUP_SCHEDULE` and `BACKUP_RETENTION_DAYS` in `shared/.env`. Retention preserves
the newest complete backup even when it is older than the configured period.
Restore verifies every required file before replacing SQL, requires the same
PostgreSQL major and selects the exact recorded Release. It creates a safety
backup, imports with stop-on-error semantics, then stages and verifies content
before activating it. Every managed row is rebound to the canonical local store;
local recovery mode clears source S3 configuration in generated service files.
The original operator environment remains preserved.

A successful complete restore starts App and dictionary-service for acceptance
and **keeps maintenance enabled**. Verify ordinary authenticated login, retained
learning state, content reads and audio Range access, then run `sudo noquitlingo resume`.
An incomplete recovery marker blocks startup and resume until complete content
has been activated. Updating to a newer Release is a separate operation.

Older SQL/clip version 1/2 backups require explicit `--database-only`. This imports
SQL for diagnosis, retains maintenance and the incomplete marker, and leaves App
stopped. A retry after an incomplete recovery retains an explicitly partial
forensic SQL archive without a recovery manifest. This preserves evidence even
when the interrupted import has no Alembic table. If an earlier attempt already
dropped the database, the CLI explicitly reports that no forensic SQL is available
and recreates it from the verified complete input.

## Status And Compose

```bash
sudo noquitlingo status
sudo noquitlingo status --json
sudo noquitlingo compose ps
sudo noquitlingo compose logs --tail=200 app dictionary-service gateway postgres
sudo noquitlingo cleanup
```

Use `noquitlingo compose` rather than bare Compose so the selected Release,
operator environment, Runtime PostgreSQL image, HTTPS overlay, and optional
`shared/compose.override.yml` are included consistently.

`status` reports current and previous Releases, source commit and dirty state,
Runtime version, maintenance state, expected and observed image IDs, expected
and observed Alembic revision, PostgreSQL version, ingress health, latest
complete backup, and Compose service state. JSON output does not include
secrets.

`cleanup` removes only incomplete descriptor staging directories, expired
complete backup pairs, and App Releases other than `current` and `previous`
together with their App/Gateway tags. It does not delete Runtime versions,
Docker volumes, user configuration, protected data, or globally prune Docker.

Mutating lifecycle commands and `noquitlingo compose` hold the same host lock. A
concurrent invocation fails or waits before changing state; `noquitlingo status`
remains available for observation.

## HTTPS

For guided automatic HTTPS, NoQuitLingo rehearses renewal before starting the App
and schedules `noquitlingo renew-tls` four times a day. Keep the original public
TCP 80 validation route available. A renewed certificate reloads only NoQuitLingo’s
Gateway. For guided certificate files, renew externally and pass the new files
with `sudo noquitlingo renew-tls <fullchain.pem> <privkey.pem>`. Keep `connection/`
with the other host configuration. In proxy mode, renew through your proxy.

For **manual HTTPS with `--env-file`**, Gateway terminates TLS. Configure the
complete certificate tree in `shared/.env`:

```env
USE_HTTPS=true
HTTP_PORT=80
HTTPS_PORT=443
HTTPS_SERVER_NAME=learn.example.com
TLS_CERTS_PATH=/etc/letsencrypt
TLS_CERTIFICATE_FILE=live/learn.example.com/fullchain.pem
TLS_PRIVATE_KEY_FILE=live/learn.example.com/privkey.pem
CORS_ALLOWED_ORIGINS='["https://learn.example.com"]'
WS_ALLOWED_ORIGINS='["https://learn.example.com"]'
```

Mount the complete certificate tree rather than individual `live/` symlink
targets so Let's Encrypt relative links remain valid. If the host has no
certificate yet, install with `USE_HTTPS=false`, issue the certificate through
the running HTTP Gateway, then enable HTTPS in `shared/.env`.

Gateway serves HTTP-01 files from `<DATA_ROOT>/acme`, so Certbot can use
`--webroot` without stopping the application. The command below uses the
default data root; substitute the configured absolute path when it differs:

```bash
sudo certbot certonly \
  --webroot \
  --webroot-path /opt/noquitlingo/shared/data/acme \
  -d learn.example.com
```

After enabling HTTPS or changing allowed origins, apply only the affected
application services:

```bash
sudo noquitlingo compose config --quiet
sudo noquitlingo compose up -d --no-build --no-deps app gateway
sudo noquitlingo compose exec -T gateway nginx -t
sudo noquitlingo status
```

After certificate renewal:

```bash
sudo noquitlingo reload-tls
sudo noquitlingo status
```

Direct IPv4 HTTPS requires a trusted certificate whose subject alternative name
contains that IPv4 address. In manual setups, certificate issuance and renewal
remain operator-owned.

### Public IPv4 certificate for a manual install

Let's Encrypt IP certificates require Certbot 5.4 or newer and the
`shortlived` profile. They are valid for about six days, so automatic renewal
is mandatory. In this manual example, public TCP ports 80 and 443 must reach
Gateway.

For a fresh install, check that both example certificate names are unused.
If either exists, choose distinct names throughout. Delete only the staging
lineage created in this procedure. Do not rename an existing lineage.

Issue a staging certificate first, then the trusted certificate:

```bash
sudo certbot certonly \
  --staging \
  --non-interactive \
  --agree-tos \
  --email <operator-email> \
  --preferred-profile shortlived \
  --webroot \
  --webroot-path /opt/noquitlingo/shared/data/acme \
  --ip-address <public-ip> \
  --cert-name noquitlingo-ip-staging

sudo certbot certonly \
  --non-interactive \
  --agree-tos \
  --email <operator-email> \
  --preferred-profile shortlived \
  --webroot \
  --webroot-path /opt/noquitlingo/shared/data/acme \
  --ip-address <public-ip> \
  --cert-name noquitlingo-ip \
  --deploy-hook '/usr/local/bin/noquitlingo reload-tls'

sudo certbot delete --cert-name noquitlingo-ip-staging --non-interactive
```

Use these operator values:

```env
USE_HTTPS=true
HTTPS_SERVER_NAME=<public-ip>
TLS_CERTS_PATH=/etc/letsencrypt
TLS_CERTIFICATE_FILE=live/noquitlingo-ip/fullchain.pem
TLS_PRIVATE_KEY_FILE=live/noquitlingo-ip/privkey.pem
CORS_ALLOWED_ORIGINS='["https://<public-ip>"]'
WS_ALLOWED_ORIGINS='["https://<public-ip>"]'
```

Verify renewal and the trusted endpoint:

```bash
sudo certbot renew --cert-name noquitlingo-ip --dry-run
sudo noquitlingo reload-tls
sudo noquitlingo status
curl --fail --show-error https://<public-ip>/health
```

Confirm that the Certbot installation schedules `certbot renew` at least twice
per day through its systemd timer, Snap timer, or cron integration.

### Migrate legacy stop/start renewal hooks

An existing Certbot lineage can retain `authenticator = standalone` and hooks
that stop Gateway before renewal and run `noquitlingo compose up ... gateway` after
it. Updating NoQuitLingo does not rewrite operator-owned Certbot configuration.
These hooks interrupt ingress, and older Runtimes can start the retired `app`
slot instead of the active blue/green backend. Certificate renewal can succeed
while the post-hook fails and leaves Gateway stopped; inspect hook errors as
well as the renewal service's exit status.

On the selected host, inspect `/etc/letsencrypt/renewal/<cert-name>.conf`, the
`/etc/letsencrypt/renewal-hooks/` directories and any custom scheduler. Back up
the lineage configuration outside the renewal directory, then remove the
legacy Gateway stop/start `pre_hook` and `post_hook` entries and equivalent
hook scripts. Preserve unrelated certificate settings and hooks.

With Gateway running and its HTTP-01 webroot reachable, use Certbot 5.4 or
newer to test and save the replacement configuration (substitute the actual
certificate name and configured data root):

```bash
sudo certbot reconfigure --cert-name '<existing-cert-name>' \
  --webroot --webroot-path /opt/noquitlingo/shared/data/acme \
  --deploy-hook '/usr/local/bin/noquitlingo reload-tls'
sudo certbot renew --cert-name '<existing-cert-name>' --dry-run
sudo noquitlingo reload-tls
sudo noquitlingo status
```

Require successful reconfiguration and dry-run, confirm the saved lineage uses
`webroot` without the old stop/start hooks, and verify authenticated API/media
requests. `reload-tls` validates Nginx configuration, reloads it gracefully and
checks ingress. Gateway waits for the active backend on startup, but this
does not make standalone renewal interruption-free. Use the Runtime installer
for upgrades; never edit an installed version.

If Gateway was already left stopped, first verify the selected backend and
routing with `noquitlingo status` and inspect all backend containers. After confirming
the selected backend is healthy, recover Gateway without starting dependencies:

```bash
sudo noquitlingo compose up -d --no-build --no-deps gateway
sudo noquitlingo status
```

Do not stop a second backend merely because it exists: an unfinished deployment
may still be draining admitted work. A proven accidentally started container
should be addressed by its exact identity; `noquitlingo compose ... app` resolves to
the active backend slot and can stop the healthy serving instance.

Cloudflare Origin CA certificates use a separate lifecycle. Do not install
Certbot stop/start hooks for them. Track the source certificate's actual expiry
and replace/reload it before that date; Cloudflare's edge-certificate renewal
does not replace the certificate installed on the origin.

## Dictionaries

The App image does not include compiled dictionaries or import raw MDX/MDD
files. Supply a complete compiled artifact root under
`DICTIONARY_ARTIFACTS_PATH`:

```text
registry.json
<source-id>/manifest.json
<source-id>/<compiled files>
```

The directory is mounted read-only in dictionary-service. Empty, invalid, and
ready dictionary states do not block the main App. Inspect readiness with:

```bash
sudo noquitlingo compose exec -T dictionary-service \
  curl -fsS http://127.0.0.1:8011/readyz
```

For a configured dictionary deployment, require `dictionary_state=ready` and a
non-zero `queryable_source_count`. HTTP 200 alone also covers intentionally
unconfigured and invalid states. The root `registry.json` must list every
source manifest. See
[`docs/playbooks/dictionary-runtime.md`](../../docs/playbooks/dictionary-runtime.md)
for the artifact contract.

## Podcast Discovery

The default Self-host configuration uses Apple discovery only. Podcast Index
credentials stay in the operator-owned `/opt/noquitlingo/shared/.env`; never add
them to Web/Mobile public variables or Release descriptors. To enable Podcast
Index after its external-use requirements are approved, set a recognizable
User-Agent and update the enabled provider list, for example:

```env
PODCAST_DISCOVERY_ENABLED_PROVIDERS=apple,podcast_index
PODCAST_INDEX_API_KEY='<secret>'
PODCAST_INDEX_API_SECRET='<secret>'
PODCAST_INDEX_USER_AGENT=NoQuitLingo/<deployed-version> (<operator-contact>)
```

Keep the outer single quotes around credentials containing `$`, `#`, or spaces.
Docker Compose treats an unquoted `$NAME` as variable interpolation and replaces
an unset name with an empty string, which can silently truncate a secret.

An App update never rewrites the existing user-owned environment. Compare it
with the active Runtime's `.env.example` when adopting new settings and edit the
shared file explicitly. Container environment is fixed at creation time, so
`docker restart` and `docker compose restart` do not reload the file. Recreate
the App and verify status:

```bash
sudo noquitlingo compose up -d --no-build --no-deps --force-recreate app
sudo noquitlingo status
```

The current integration keeps discovery provider-neutral and also resolves
RSS-advertised Podcasting 2.0 chapter documents into episode data. Chapter UI
is not part of this rollout; existing server-generated AI transcripts remain
the player contract. Allowing private RSS feeds is a separate trust decision and
does not grant discovery or artwork fetches private-network access. See
[`docs/playbooks/environment-configuration.md`](../../docs/playbooks/environment-configuration.md)
and [`docs/playbooks/podcast-system-runtime.md`](../../docs/playbooks/podcast-system-runtime.md).

## Speech Recognition

Reading, playback and existing transcripts work without speech credentials.
To enable server recognition, use Runtime `1.0.18` or newer with a compatible
App. For Alibaba Cloud Model Studio, uncomment these lines in `shared/.env`.
Replace the entire example hostname with your workspace hostname (no scheme
or path), use its matching key and keep only the features you need:

```env
ASR_MAIN_PROVIDER=aliyun
ASR_MAIN_WORKSPACE_HOST=example-workspace.region.maas.aliyuncs.com
ASR_MAIN_API_KEY='<your-api-key>'
ASR_MAIN_FEATURES=live_cc,podcast_alignment,dictation,clip,podcast_transcription
```

Check model and recording-host access separately. Each feature belongs to at
most one profile. A missing or empty feature list enables nothing; a key alone
does not select a route. The Runtime passes only selected profile fields to
the private App environment. It does not rewrite your settings. Replace old
routing settings manually and [recreate the App](../../docs/playbooks/environment-configuration.md#self-host-quoting-and-reload-semantics).
Remove profile settings before rolling back to an incompatible App.

Review the recipients in **Settings → AI permissions**. Changing providers
will not prompt users again. Live CC and alignment share **Podcast subtitles**.
Alignment needs a configured Live CC provider, not an active caption session.
Clip and dictation have separate choices. See
[profile examples](../../docs/playbooks/environment-configuration.md#speech-recognition-profiles)
for Deepgram Clip, iFLYTEK, local Voxtral and worker setup.

## Remote Transcription

Mobile defaults to `PODCAST_MOBILE_TRANSCRIPTION_INPUT=publisher_url`. With
`podcast_transcription` assigned to Aliyun `fun-asr`, the provider fetches the
stored public HTTPS enclosure without a staging URL. Set `disabled` to turn
off new Mobile jobs, or `mobile_upload` to upload the exact downloaded audio.
For `mobile_upload` with a remote worker or provider, set
`TRANSCRIPTION_STAGING_PUBLIC_BASE_URL` to a base URL that executor can reach.
Keep `TRANSCRIPTION_SERVICE_API_KEYS` blank unless serving incoming worker
requests. Replace any placeholder with a private random key on the worker. See
[`docs/playbooks/podcast-transcription-deployment-modes.md`](../../docs/playbooks/podcast-transcription-deployment-modes.md).

## Filesystem Backups

`noquitlingo backup` protects PostgreSQL and the supported content tree. Use host
snapshots or another backup tool for host configuration and other durable files:

```text
/opt/noquitlingo/shared/.env
/opt/noquitlingo/shared/runtime.env
/opt/noquitlingo/shared/compose.override.yml
/opt/noquitlingo/shared/data/app
/opt/noquitlingo/shared/data/dictionary-artifacts
/opt/noquitlingo/shared/data/resources
/opt/noquitlingo/shared/data/tls
/opt/noquitlingo/shared/backups
```

Back up an external `TLS_CERTS_PATH`, such as `/etc/letsencrypt`, separately.
The content exporter refuses private-key paths, symlinks and unknown content
roots; host configuration, dictionaries, resources and TLS follow the operator's
separate backup policy. Do not copy a live PostgreSQL data directory as an ordinary
filesystem backup; use `noquitlingo backup` or a storage snapshot with PostgreSQL-consistent
quiescing. ACME challenge files and the Gateway podcast cache are disposable.

## Failed Operations

A failed same-revision update leaves the target as `current` and the old Release
as `previous`. Without `--keep-maintenance`, it does not proactively enter
maintenance because no database mutation runs, but a failed final ingress check
enables maintenance as a fail-closed health response. With `--keep-maintenance`,
maintenance stays enabled even when internal health succeeds. Inspect logs and use
`noquitlingo rollback` when returning to `previous`.

A failed database-changing operation leaves maintenance enabled and prints its
verified safety backup. Inspect state before recovery:

```bash
sudo noquitlingo status
sudo noquitlingo compose logs --tail=200 app dictionary-service gateway postgres
sudo noquitlingo restore <printed-safety-backup.sql.gz> --yes
```

Do not delete the maintenance marker merely to hide a failed migration. See
[Self-host Recovery](../../docs/playbooks/self-host-recovery.md) for recovery
boundaries.
