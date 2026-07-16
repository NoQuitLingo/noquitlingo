# Self-host Release, Update, Rollback, and Restore Design

**Date:** 2026-07-15

**Status:** Implemented

**Scope:** Source-free, single-operator Linux installations running on one
Docker Compose host with the bundled PostgreSQL service

## Related Documents and Authority

- [Self-host Release Playbook](../playbooks/self-host-release.md) is the current
  operational source of truth.
- [Database Management Playbook](../playbooks/database-management.md) describes
  the current Alembic workflow.
- [Post-change Verification](../playbooks/post-change-verification.md) defines
  repository-wide verification expectations.
- [Current Self-host README](../../deploy/self-host/README.md) is the guide
  shipped by the existing flat Bundle.

This document replaces the earlier, broader recovery design. It deliberately
targets the operating model used by common single-host open-source projects:
short maintenance windows are acceptable, one operator controls the host, and
Docker Compose owns the application stack. It does not reproduce cloud rollout
or database orchestration features.

The Self-host playbook and shipped README describe the implemented operator
interface. This document remains the design and acceptance record.

## 1. Problem

The current Self-host Bundle is source-free and uses prebuilt images, but its
runtime files are replaced in one flat directory. Release identity, user
configuration, active image selection, and rollback markers are mixed together.
The current backup metadata is too weak to identify or verify a restore, and an
image rollback does not reliably coordinate an Alembic downgrade.

For a single-host user, the required outcome is simpler than a commercial
deployment platform:

1. install one verified Bundle without source or build tools;
2. update to a newer verified Bundle with one command;
3. return to the version that was running before the update with one command;
4. create and restore verified database backups;
5. preserve user configuration and filesystem data across every operation;
6. fail clearly and leave the site in maintenance when an operation cannot
   complete.

The solution does not need traffic shifting, replicas, schema compatibility
matrices, automatic database failover, or a general recovery state machine.

## 2. Design Principles

1. **Optimize for one Linux host.** Brief downtime during database changes is
   expected and preferred over online migration complexity.
2. **Expose a small user interface.** `lumora install`, `lumora update`, and
   `lumora rollback` are the primary lifecycle commands.
3. **Keep complete Releases immutable.** App, Gateway, Compose, scripts, and
   metadata move together.
4. **Keep configuration and data shared.** A Release never owns or rewrites
   user secrets, App data, dictionaries, TLS files, cache, or backups.
5. **Back up before changing a working database.** Update, rollback, and restore
   all create and verify a logical safety backup before database mutation.
6. **Use Alembic directly.** Update runs upgrade; rollback runs downgrade. The
   rollback may discard data introduced by the newer version.
7. **Guarantee only the local previous version.** The rollback target is the
   Release that was actually running on this host before the latest update.
8. **Prefer refusal to guessing.** Invalid artifacts, unsupported platforms,
   unknown database revisions, PostgreSQL major changes, and missing backups
   stop before mutation.
9. **Keep exceptional recovery manual.** A failed operation stays in
   maintenance and prints the backup and recovery commands. The CLI does not
   implement automatic resume or a durable operation journal.
10. **Leave cloud concerns to cloud platforms.** Registry rollout, replicas,
    canaries, managed databases, and traffic orchestration are outside this
    single-host contract.

## 3. Goals

1. Build platform-specific, source-free Release Bundles for `linux/amd64` and
   `linux/arm64`.
2. Install Releases under an immutable versioned directory without requiring
   Git, Node, Python, `uv`, pnpm, or `jq` on the server.
3. Verify the outer Bundle, every immutable payload file, and every loaded image
   identity before use.
4. Provide one-command update with maintenance mode, safety backup, same-major
   PostgreSQL image update, Alembic upgrade, and health verification.
5. Provide one-command rollback to the locally previous Release with a safety
   backup and Alembic downgrade.
6. Allow users to skip published versions when updating and still return to the
   version that was previously installed on their host.
7. Provide verified plain-SQL gzip backups with small machine-readable metadata.
8. Restore a backup in place together with the exact Release recorded by that
   backup.
9. Keep only current and previous Release artifacts by default so disk use is
   bounded.
10. Prove the normal lifecycle with real Docker and PostgreSQL tests.

## 4. Non-goals

This version does not include:

- Registry image pull or publication;
- Docker Hub, GHCR, or private registry integration;
- external or managed PostgreSQL;
- PostgreSQL major-version upgrade;
- PostgreSQL replication, clustering, high availability, PITR, or snapshots;
- Kubernetes, Swarm, Blue/Green, Canary, Rolling Update, or traffic weighting;
- zero-downtime database migration;
- schema compatibility labels or rollback compatibility matrices;
- migration risk scanning or destructive-migration classification;
- a data-preserving downgrade guarantee;
- isolated-database restore or Blue/Green database cutover;
- automatic rollback after update failure;
- automatic recovery after downgrade or restore failure;
- a durable operation journal or automatic interrupted-operation resume;
- automatic filesystem backup of App data, dictionaries, resources, or TLS;
- backup encryption or off-site transport;
- Release signing, Sigstore/cosign, SBOM publication, or provenance attestation;
- automatic ACME certificate issuance or renewal;
- Podman, Windows-hosted, or macOS-hosted production support;
- local CPU OCR image variants in official Self-host Releases;
- a public CLI for migrating the current legacy production deployment.

These may be designed later when a concrete need exists.

## 5. Terminology

| Term             | Meaning                                                                                                     |
| ---------------- | ----------------------------------------------------------------------------------------------------------- |
| Release          | One immutable App/Gateway runtime with its exact Compose files, CLI, scripts, metadata, and image archive.  |
| Release Bundle   | A compressed platform-specific archive containing one Release.                                              |
| Current          | The Release currently selected by the `current` symlink. It may be unhealthy while maintenance is active.   |
| Previous         | The Release that was selected immediately before current. It is the only `rollback` target.                 |
| Runtime contract | The version of the Release layout, CLI, Compose, and metadata protocol.                                     |
| Safety backup    | A verified logical database backup created immediately before update, rollback, or restore mutation.        |
| Maintenance      | A shared flag that keeps Gateway available but returns HTTP 503 while write-producing services are stopped. |
| Protected data   | User-owned configuration and filesystem paths that Release lifecycle commands never replace or delete.      |

`current` means selected, not necessarily healthy. `lumora status` reports the
selected Release, observed health, maintenance state, and database revision
separately.

## 6. Supported Platform

The runtime contract supports:

- a Linux host;
- `linux/amd64` or `linux/arm64`;
- Bash;
- Docker Engine;
- Docker Compose v2;
- `tar`, `gzip`, and `sha256sum`;
- `curl` only when install or update receives an HTTPS URL.

The fixed installation root is:

```text
/opt/lumoralingo
```

The installed command is:

```text
/usr/local/bin/lumora -> /opt/lumoralingo/current/lumora
```

The Release build may run on Windows or Linux, but the installed runtime is
Linux-only.

## 7. Installation Layout

```text
/opt/lumoralingo/
  current -> releases/v0.2.0/
  previous -> releases/v0.1.0/
  releases/
    v0.2.0/
      lumora
      release-manifest.json
      release-bootstrap.env
      SHA256SUMS
      compose.yml
      compose.https.yml
      README.md
      LICENSE
      scripts/
      gateway/
      postgres/
      images/
        lumoralingo-v0.2.0-linux-amd64.tar
  shared/
    .env
    runtime.env
    compose.override.yml
    maintenance/
      enabled
    data/
      app/
      postgres/
      resources/
      dictionary-artifacts/
      tls/
    cache/
      podcast/
    backups/
```

Rules:

1. A validated version is never replaced in place.
2. `current` and `previous` are updated through atomic symlink replacement.
3. Only current and previous Release directories and image archives are retained
   after a successful lifecycle operation.
4. `shared/.env` is user-owned, mode `0600`, and is never rewritten by the CLI.
5. `shared/runtime.env` is CLI-owned, mode `0600`, and contains only the active
   PostgreSQL image reference.
6. `shared/compose.override.yml` is optional and is included by every Compose
   operation.
7. Missing default data directories may be created. Existing protected paths
   are never cleared, seeded, copied over, or recursively moved by Release
   commands.
8. Users may replace default bind paths or use named/external volumes through
   `.env` and the Compose override.

## 8. Configuration Ownership

### 8.1 User configuration

Each published Release provides `lumora.env.example` as a separate Release asset
and inside the Bundle documentation. Installation is explicit:

```bash
sha256sum --check lumora.sha256
cp lumora.env.example lumora.env
# Edit passwords, ports, paths, HTTP/HTTPS, and optional integrations.
sudo bash lumora install <bundle> --env-file ./lumora.env
```

The installer validates the file and copies it to `shared/.env` only when no
configuration exists. An existing file is never overwritten.

Optional settings use application or Compose defaults. If a newer Release adds
a required setting, update preflight lists the missing key and stops. The user
updates `shared/.env` and reruns the command.

### 8.2 Script-owned runtime configuration

`shared/runtime.env` stores only:

```env
POSTGRES_IMAGE=<active immutable image reference>
```

It is updated atomically only after a same-major PostgreSQL replacement starts
successfully. App rollback never changes it.

### 8.3 Environment parsing

The CLI never executes:

```bash
source shared/.env
```

Compose reads user configuration with `--env-file`. The App image contains a
small metadata CLI that validates JSON and exact-key environment values. This
avoids requiring host Python or `jq` and avoids interpreting secrets as shell
code.

`release-bootstrap.env` is an immutable, strictly parsed projection containing
only runtime contract, Release version, platform, image references, expected
image IDs, and image archive location. The installer checks the loaded App image
ID before executing it. The metadata CLI then verifies the complete projection
against `release-manifest.json` before Compose starts.

## 9. Release Artifact Contract

### 9.1 Published assets

A SemVer Release publishes:

```text
lumora
lumora.sha256
lumora.env.example
lumoralingo-self-host-v0.2.0-linux-amd64.tar.gz
lumoralingo-self-host-v0.2.0-linux-amd64.tar.gz.sha256
lumoralingo-self-host-v0.2.0-linux-arm64.tar.gz
lumoralingo-self-host-v0.2.0-linux-arm64.tar.gz.sha256
```

The standalone `lumora` file is the first-install bootstrap. After installation,
the `/usr/local/bin/lumora` symlink uses the CLI from the selected Release.

### 9.2 Minimal Release manifest

`release-manifest.json` is authoritative and versioned. Its required meaning is:

```json
{
  "manifest_version": 1,
  "runtime_contract": "self-host-v2",
  "release": {
    "version": "v0.2.0",
    "source_commit": "<git-sha>",
    "created_at": "2026-07-15T00:00:00Z",
    "platform": "linux/amd64"
  },
  "images": {
    "app": {
      "ref": "lumoralingo/app:v0.2.0-amd64",
      "image_id": "sha256:<config-digest>"
    },
    "gateway": {
      "ref": "lumoralingo/gateway:v0.2.0-amd64",
      "image_id": "sha256:<config-digest>"
    },
    "postgres": {
      "ref": "lumoralingo/postgres:16-alpine-sha256-<digest>",
      "image_id": "sha256:<config-digest>",
      "major": 16
    }
  },
  "database": {
    "alembic_revision": "<revision>"
  }
}
```

The manifest intentionally does not contain schema contracts, target-specific
rollback declarations, migration classifications, registry digests, deployment
state, or cloud rollout metadata.

The PostgreSQL entry is the tested default carried by the Bundle. The active
runtime may use a newer same-major image after App rollback, as recorded in
`shared/runtime.env`.

### 9.3 Integrity layers

Release verification has three required layers:

1. The outer `.sha256` is checked before extraction.
2. `SHA256SUMS` checks every immutable payload file after safe extraction.
3. After `docker load`, each local image ID and platform must equal the manifest.

Checksums detect corruption and accidental replacement. They do not authenticate
a malicious source that can replace both an artifact and its checksum. Signing
is deferred.

### 9.4 Build requirements

The local Release builder:

1. requires a clean Git worktree and records exact `HEAD`;
2. requires a unique SemVer version and does not overwrite formal output;
3. requires the latest formal Release manifest, or an explicit initial-baseline
   declaration for the first Release;
4. requires one Alembic head and records its exact revision;
5. runs the migration round-trip gate for revisions added since that formal
   Release;
6. builds standard App and Gateway images without local CPU OCR dependencies;
7. builds separate amd64 and arm64 image identities and Bundles;
8. includes a digest-pinned, tested PostgreSQL image for first install and
   same-major update;
9. records OCI labels, local image IDs, and platform;
10. packages exact Compose, Gateway, CLI, scripts, database initialization, README,
    and license files;
11. creates the offline image archive, internal checksums, compressed Bundle, and
    outer checksum.

Formal Release assets are built locally and uploaded to GitHub Releases manually.
This phase does not add a CI/CD publishing workflow.

## 10. CLI Contract

The public interface is:

```bash
lumora install <bundle-path-or-url> --env-file <path>
lumora update <bundle-path-or-url> [--dry-run] [--yes]
lumora rollback [--dry-run] [--yes]
lumora backup
lumora restore <backup.sql.gz> [--bundle <bundle-path-or-url>] [--yes]
lumora status [--json]
lumora cleanup
```

Rules:

1. `update` only accepts a target SemVer greater than current.
2. `rollback` has no target argument and only selects previous.
3. A user who rolled back and wants the newer Release again runs `update` with
   that Bundle. An already installed identical Release is reused.
4. Update may skip published versions. Previous means the version that was
   actually running on this host before update.
5. Update and rollback show source version, target version, database revisions,
   PostgreSQL image action, and safety backup location before one ordinary
   `y/N` confirmation.
6. `--yes` skips only that ordinary confirmation.
7. `--dry-run` exists only for update and rollback. It may download and inspect
   temporary artifacts but does not load images, change installed Releases,
   alter symlinks, mutate containers, create backups, or touch the database.
8. HTTPS URLs are explicit. The CLI downloads the Bundle and adjacent checksum;
   it does not discover or install `latest` automatically.

A local Bundle path also requires its adjacent `.sha256` file.

## 11. First Install

`lumora install` performs:

1. verify supported Linux architecture, Docker, Compose, host tools, and fixed
   installation root;
2. validate the supplied user environment file and basic format without exposing
   secrets;
3. verify the outer Bundle checksum;
4. inspect the archive and reject path traversal or unsafe links;
5. extract into a temporary directory under `/opt/lumoralingo`;
6. verify `SHA256SUMS` and strictly parse the bootstrap runtime contract,
   platform, and SemVer;
7. load the offline image archive;
8. compare the loaded App image ID with the strictly parsed bootstrap value;
9. run that App image's metadata CLI, validate the manifest and user environment,
   and verify all image IDs and the bootstrap projection against the manifest;
10. atomically install the immutable Release directory;
11. create only missing shared directories and copy the supplied `.env` with
    mode `0600`;
12. initialize `runtime.env` with the Bundle PostgreSQL image;
13. point `current` at the Release and leave `previous` absent;
14. start PostgreSQL, migrate to the exact manifest revision, and start the
    remaining services;
15. run the full practical health gate;
16. install `/usr/local/bin/lumora` and report the configured URL.

An empty dictionary directory is valid and reports `unconfigured`. The first
install has no rollback target.

## 12. Update

### 12.1 Preflight

Before mutation, `lumora update` verifies:

- current and target Release metadata and checksums;
- target SemVer is greater than current;
- runtime contract and host platform match;
- the target image archive and expected image identities;
- user environment and merged Compose configuration;
- required protected paths are resolvable;
- current observed Alembic revision is known and can reach the target revision;
- target PostgreSQL major equals the active major;
- target PostgreSQL server version is not older than the active server version;
- sufficient disk space exists for target Release files, image loading, one
  safety backup, and a fixed operating margin.

Insufficient space is a hard refusal. The CLI never frees space by deleting user
data, dictionaries, TLS, volumes, or unrelated Docker resources.

### 12.2 Mutating flow

After confirmation, update performs:

```text
Install and verify target Release and images
  -> enable Gateway maintenance
  -> stop App writes and scheduled backup
  -> create and verify a safety backup
  -> previous = old current; current = target
  -> update PostgreSQL image when allowed
  -> run target Alembic upgrade to exact target revision
  -> start target App, dictionary, backup, and Gateway services
  -> run practical health gate
  -> disable maintenance
  -> retain only current and previous Releases
```

The symlinks change after the safety backup but before PostgreSQL and schema
mutation. This lets a failed target remain current while previous identifies the
rollback target. No pending-operation journal is required.

### 12.3 PostgreSQL patch update

Every Bundle contains the PostgreSQL image tested with that Release.

- First install uses it.
- Update replaces the active image when the target reports the same major and a
  server version equal to or newer than the active server version.
- The same persistent PostgreSQL data directory is reused for same-major patch
  updates.
- `runtime.env` changes only after the new PostgreSQL container is ready.
- App rollback never lowers PostgreSQL.
- A major change, such as 16 to 17, is refused.
- A target with an older same-major server version is also refused.

PostgreSQL major upgrade is a future, separate maintenance design.

### 12.4 Update failure

If migration, startup, or health verification fails:

1. update exits non-zero;
2. maintenance remains enabled;
3. current remains the selected target and previous remains the old Release;
4. the safety backup path and relevant logs are printed;
5. the user is instructed to inspect `lumora status` and run `lumora rollback`.

Update does not invoke rollback automatically.

## 13. Rollback

### 13.1 Scope

`lumora rollback` returns to the Release selected by previous. Previous may be
several published versions behind current because update is allowed to skip
versions.

Rollback is refused when:

- previous does not exist;
- previous is not lower than current;
- target Release checksums or images cannot be verified;
- active PostgreSQL major is unsupported by target;
- the observed database revision is unknown or cannot downgrade to target.

If a retained image is missing from Docker, rollback reloads it from the
previous Release image archive.

### 13.2 Mutating flow

After confirmation, rollback performs:

```text
Enable Gateway maintenance
  -> stop App writes and scheduled backup
  -> create and verify a safety backup
  -> use the current App image to downgrade to previous revision when needed
  -> swap current and previous
  -> start the target Release with the active PostgreSQL image
  -> run practical health gate
  -> disable maintenance
```

The current App image runs downgrade because it contains every migration added
between previous and current. Switching to the old image before downgrade would
lose those migration definitions.

If current and previous have the same Alembic revision, rollback skips database
mutation and switches the complete Release only.

### 13.3 Data-loss contract

Alembic downgrade is allowed to remove tables, columns, constraints, or data
introduced by the newer Release. It does not promise to preserve writes made
after update. Files created under protected App data remain on disk and may
become unreferenced.

The mandatory pre-rollback backup preserves the newer database for manual
recovery or inspection.

### 13.4 Rollback failure

If downgrade or target health verification fails, rollback stops immediately,
keeps maintenance enabled, and prints the safety backup and manual recovery
entry point. It does not try a forward migration, automatic backup restore, or
automatic Release switch.

After a successful rollback, reactivating the newer version uses `lumora update`
with the newer Bundle. `rollback` is not a bidirectional toggle.

## 14. Alembic Release Policy

The first implementation Release establishes the existing Alembic head as its
baseline. It has no earlier Self-host rollback guarantee.

For every later Release:

1. Alembic must have exactly one head.
2. A Release with no new migration needs no downgrade work.
3. Every newly added migration must implement an executable downgrade.
4. A real PostgreSQL gate executes the new path as upgrade, downgrade, and
   upgrade again.
5. The observed revision must equal each expected endpoint.
6. A failed round trip blocks Release construction.
7. The gate proves command execution, not preservation of data introduced by the
   new version.
8. There is no static destructive-operation scanner, migration policy catalog,
   or extra destructive confirmation.

Because each migration edge is tested and the current image contains the full
history, an installation may update across several published versions and
downgrade through those edges to its actual previous revision.

All Alembic upgrade and downgrade operations run while maintenance is enabled
and write-producing services are stopped.

## 15. Backup Contract

### 15.1 Files

Backups remain PostgreSQL plain SQL compressed with gzip:

```text
lumoralingo-<UTC timestamp>-<label>.sql.gz
lumoralingo-<UTC timestamp>-<label>.sql.gz.manifest.json
```

The minimal sidecar manifest records:

- manifest and backup format version;
- exact filename and byte size;
- SHA-256;
- UTC creation time;
- label or operation reason;
- database name;
- Release version;
- Alembic revision;
- PostgreSQL server version and major.

### 15.2 Creation

Backup creation:

1. writes the dump and manifest to temporary files;
2. propagates `pg_dump`, gzip, and pipeline errors;
3. uses restrictive permissions;
4. validates gzip integrity;
5. validates size and SHA-256;
6. records live Release, revision, and PostgreSQL facts;
7. atomically publishes the dump and then its manifest.

It does not restore every backup into a temporary database. Deep verification is
outside v1.

### 15.3 Schedule and retention

The default schedule is daily at 02:00 UTC with 14-day retention. Schedule and
retention are configurable in `shared/.env`.

Scheduled and operation safety backups follow the same default retention.
Cleanup removes only complete backup/manifest pairs older than the configured
period.

## 16. Restore

### 16.1 Meaning

Restore returns both the database and App runtime to the Release recorded by the
backup:

```text
backup from Release A / revision 100
  -> restore database revision 100
  -> select and start Release A
```

Restore does not migrate the backup to the currently selected Release. A later
update is a separate command.

If the recorded Release was cleaned up, the user supplies its Bundle:

```bash
lumora restore <backup.sql.gz> --bundle <matching-bundle>
```

The CLI installs and verifies that Release before database mutation.

### 16.2 Preconditions

Restore verifies:

- backup manifest version, file name, size, checksum, and gzip integrity;
- backup Release identity and Alembic revision;
- target Release checksums, platform, and image IDs;
- active and backup PostgreSQL majors are equal;
- user configuration and Compose are valid;
- sufficient disk exists for a new safety backup and restore work.

Cross-major restore is refused.

### 16.3 In-place flow

After confirmation, restore performs:

```text
Enable Gateway maintenance
  -> stop App writes and scheduled backup
  -> create and verify a backup of the current database
  -> previous = old current; current = backup Release
  -> drop and recreate the canonical database
  -> import SQL with stop-on-error semantics
  -> verify restored Alembic revision
  -> start the backup Release
  -> run practical health gate
  -> disable maintenance
  -> retain only current and previous Releases
```

Restore does not create an isolated database or preserve the old database in the
cluster. The pre-restore safety backup is the recovery point.

If import or health verification fails, restore leaves maintenance enabled and
prints the pre-restore backup and manual recovery command. It does not restore
the safety backup automatically.

## 17. Maintenance and Health

### 17.1 Maintenance

Update, rollback, and restore enable a shared maintenance flag before stopping
write-producing services. Gateway remains available and returns a simple HTTP
503 response with `Retry-After` for public App and Web traffic.

The maintenance flag survives container recreation and is removed only after
the selected Release passes the final health gate. A failed command leaves it in
place.

### 17.2 Practical health gate

A lifecycle command succeeds only when:

- observed App and Gateway image IDs match the selected manifest;
- PostgreSQL is ready and reports the supported major;
- `alembic_version` equals the selected Release revision;
- App `/readyz` reports database connectivity;
- dictionary-service is reachable;
- dictionary state `unconfigured` or `invalid` remains non-blocking;
- Gateway passes `nginx -t`;
- configured HTTP or HTTPS ingress `/health` succeeds;
- the Web root serves the built application.

The runtime health gate does not compare every protected mount or perform a
general host audit.

## 18. Status and Cleanup

### 18.1 Status

`lumora status` reports:

- current and previous Release versions;
- selected source commit and platform;
- maintenance state;
- expected and observed App/Gateway image IDs;
- expected and observed Alembic revision;
- configured PostgreSQL image, server version, and major;
- Compose service status and health;
- HTTP/HTTPS ingress health;
- latest complete backup.

`lumora status --json` exposes the same facts through a versioned, stable JSON
shape and never includes secrets.

### 18.2 Cleanup

Successful update keeps current and previous Release directories, archives, and
App/Gateway images. `lumora cleanup` may remove only:

- incomplete temporary Release directories;
- expired complete backup/manifest pairs;
- non-current/non-previous LumoraLingo Release directories;
- App/Gateway images proven to belong only to removed Releases.

It never runs global `docker system prune`, deletes Docker volumes, touches
dictionary artifacts, clears App data, removes TLS files, or deletes unrelated
project images.

## 19. Protected Data

| Data                    | Default location                     | Lifecycle behavior                                    |
| ----------------------- | ------------------------------------ | ----------------------------------------------------- |
| User configuration      | `shared/.env`                        | Created once from user input; never rewritten         |
| CLI runtime config      | `shared/runtime.env`                 | Only active PostgreSQL image; atomically updated      |
| Compose override        | `shared/compose.override.yml`        | Always preserved and merged                           |
| App files and downloads | `shared/data/app`                    | Preserved; not part of SQL backup or restore          |
| PostgreSQL data         | `shared/data/postgres`               | Changed only by PostgreSQL and explicit DB operations |
| Optional resources      | `shared/data/resources`              | Read-only mount; never seeded or replaced             |
| Dictionary artifacts    | `shared/data/dictionary-artifacts`   | Read-only mount; independently managed                |
| TLS certificates        | `shared/data/tls` or configured path | Read-only mount; independently managed                |
| Podcast cache           | `shared/cache/podcast`               | Preserved; independently disposable                   |
| SQL backups             | `shared/backups`                     | Managed only by backup retention and explicit cleanup |

Database rollback and restore do not roll filesystem data back in time. Files
created after a database backup may remain unreferenced. A restored database may
reference a file the operator deleted after that backup.

Full disaster recovery therefore requires a separate host-level backup of
filesystem data. The Self-host README states this limitation and gives brief
examples using the operator's preferred snapshot or file-copy tool. The CLI does
not archive filesystem data in v1.

## 20. Interrupted and Failed Commands

The design does not maintain a durable phase journal or automatically resume a
command after host restart.

Instead:

1. Bundle extraction occurs in a temporary directory and becomes a Release only
   after validation.
2. Backups are published through temporary files and atomic rename.
3. User configuration is never rewritten.
4. `current`, `previous`, and `runtime.env` use atomic replacement.
5. Once a database-changing operation begins, maintenance remains enabled until
   a command completes successfully.
6. A failed command prints observed Release, database revision, backup path,
   logs, and the next manual command.
7. Before `current` changes, the operator may remove an incomplete temporary
   directory and rerun update.
8. After `current` changes, the operator uses status and either invokes rollback
   or restores the printed safety backup.

The manual recovery document covers maintenance, Compose logs, revision checks,
in-place backup restore, and correcting current/previous symlinks. It does not
duplicate every internal step of the CLI.

## 21. Verification

### 21.1 Fast tests

Fast tests cover:

- Release and backup manifest validation;
- SemVer and platform validation;
- exact-key environment parsing without shell sourcing;
- outer and inner checksum failures;
- image identity mismatch;
- CLI argument, confirmation, and update/rollback dry-run behavior;
- Compose rendering with user override;
- current/previous selection and cleanup boundaries;
- one Alembic head and the migration round-trip gate.

### 21.2 Real Docker lifecycle gate

The core real-Docker gate contains six scenarios:

1. fresh install with an empty dictionary directory;
2. update with no Alembic revision change;
3. update with real migration, including a same-major PostgreSQL image update;
4. update across skipped published versions followed by previous rollback and
   Alembic downgrade;
5. in-place restore to the exact Release recorded by a backup;
6. user config, App data, dictionary, TLS, cache, and backup sentinels surviving
   the lifecycle operations.

These scenarios assert externally observable containers, revisions, data,
symlinks, backups, and health rather than shell wording.

### 21.3 Platform and HTTPS smoke

- The full lifecycle gate runs on amd64.
- The formal amd64 Bundle receives a real fresh-install health smoke.
- The formal arm64 Bundle receives a real fresh-install health smoke under a
  native ARM host or Docker Buildx/QEMU emulation.
- The amd64 Bundle receives one HTTPS smoke with temporary self-signed
  certificates.

The arm64 smoke must start PostgreSQL, App, dictionary-service, and Gateway so it
detects architecture-specific Python, Calibre, and system-binary failures.

## 22. Documentation

Implementation updates:

- the Self-host playbook as the current operator source of truth;
- the shipped README with install, update, rollback, backup, restore, status,
  cleanup, HTTPS, and filesystem-backup limitations;
- `lumora.env.example` with all supported user configuration;
- a concise manual recovery runbook;
- the post-change verification playbook with exact fast, Docker lifecycle,
  platform, and HTTPS commands.

The current production legacy-to-Self-host cutover is a one-time operator task
after the new Release gate passes. It is not a public CLI feature or a contract
in this design.

## 23. Implementation Order

### Phase 1: Contracts and builder

- Define minimal Release and backup manifests.
- Add the App-image metadata CLI.
- Build platform-specific immutable Bundles and checksums.
- Enforce clean Git, SemVer, one Alembic head, and image identity.

### Phase 2: Layout, install, and update

- Add the standalone and installed `lumora` CLI.
- Add immutable Releases, current/previous, shared configuration, and maintenance.
- Implement install, update, same-major PostgreSQL update, health, and cleanup.

### Phase 3: Rollback and migrations

- Implement previous-only rollback and direct Alembic downgrade.
- Add migration upgrade/downgrade/upgrade release gating.
- Support skipped-version update and rollback to the locally previous Release.

### Phase 4: Backup, restore, and status

- Implement SQL.gz plus minimal manifest and retention.
- Implement exact-Release, same-major, in-place restore.
- Implement human and JSON status.

### Phase 5: Verification and docs

- Add the six real Docker lifecycle scenarios.
- Add amd64, arm64/QEMU, and HTTPS Bundle smoke checks.
- Rewrite the Self-host playbook, README, environment template, recovery guide,
  and verification commands.

## 24. Acceptance Criteria

The design is implemented when:

1. a Linux user can install an amd64 or arm64 Bundle without source or build
   tools;
2. outer checksum, inner checksums, platform, and image IDs are verified;
3. user `.env`, override, and protected filesystem data survive every tested
   lifecycle operation;
4. update accepts local files and HTTPS URLs and only moves SemVer forward;
5. every update enters maintenance, creates a verified backup, and reaches the
   exact target Alembic revision;
6. same-major PostgreSQL image update works without changing the data directory;
7. PostgreSQL major change is refused;
8. rollback targets only local previous and uses current migration code to reach
   its exact revision;
9. every migration added after the baseline passes real PostgreSQL upgrade,
   downgrade, and upgrade;
10. rollback data-loss behavior is explicit in CLI output and documentation;
11. restore verifies a backup, optionally installs its Bundle, restores in place,
    and starts the exact recorded Release;
12. restore refuses a PostgreSQL major mismatch;
13. failed update, rollback, or restore remains in maintenance and prints the
    safety backup and recovery command;
14. status human and JSON output reflect selected and observed state without
    exposing secrets;
15. only current and previous Release artifacts remain after successful cleanup;
16. cleanup cannot delete volumes, protected data, or unrelated Docker resources;
17. the six real Docker lifecycle scenarios pass;
18. amd64, arm64/QEMU, and HTTPS smoke checks pass;
19. user and operator documentation describe only implemented behavior and state
    the database-only backup limitation.

## 25. Final Scope Boundary

The v1 Self-host promise is intentionally narrow:

```text
one Linux host
+ Docker Compose
+ bundled PostgreSQL
+ immutable offline Release Bundles
+ one-command update
+ one-command previous rollback using Alembic downgrade
+ verified database backup and exact-Release restore
```

If future deployment moves to a cloud platform, that platform may own image
distribution, replicas, traffic management, database snapshots, and major
upgrades. The source commit, image identity, Alembic revision, backup metadata,
and protected-data boundaries in this design remain useful without making the
single-host CLI imitate that platform.
