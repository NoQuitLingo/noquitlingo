# Online PostgreSQL backups and physical recovery exports

Runtime 2.4.0 adds an opt-in `lumora pgbackrest` command family for PostgreSQL 17.
It uses pgBackRest 2.58.0, encrypted S3 storage, zstd compression, daily full
backups and continuous WAL archiving. Routine backups keep App running. The
existing `lumora backup` and SQL/content restore commands retain their safety
and maintenance behavior, including during schema changes.

This is a database recovery layer. A physical backup includes the cluster's
roles and databases, but does not capture books, audio, clips or host
configuration. Preserve complete SQL/content backups and the independent
content storage policy described in [Self-host recovery](self-host-recovery.md).
A timestamp chosen inside an application transaction history does not establish
that external media and the chosen App Release are consistent.

## One-time setup and file locations

With the default installation root, the files have separate purposes:

| File                                                              | Purpose                                                                                                                                                  |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/opt/lumoralingo/shared/.env`                                    | Existing host/application settings, including `BACKUP_SCHEDULE`. No S3 input-file path variable is needed here.                                          |
| `/private/.env.s3` (example)                                      | Private input to `configure --s3-env-file`. The name and directory are operator choices; it may also live at `shared/.env.s3`. Keep permissions at 0600. |
| `/opt/lumoralingo/shared/pgbackrest/config/pgbackrest.conf`       | Generated repository configuration used by later backups and WAL archiving.                                                                              |
| `/opt/lumoralingo/shared/pgbackrest/config/repository-passphrase` | Generated encryption passphrase; preserve it securely off-host together with recovery configuration.                                                     |

Configure the schedule in the existing `shared/.env` before enabling:

```dotenv
BACKUP_SCHEDULE=0 2 * * *
```

Cron uses the host timezone. This means 02:00 in `Asia/Shanghai` on a host using
that timezone; on a UTC host, use `0 18 * * *` for 02:00 Beijing time. Ensure the
host cron daemon is running.

The first setup has two command stages: `configure` prepares private repository
configuration, and `enable` activates archiving and installs the host schedule.
The source `.env.s3` is an initialization input, not an extra file that App or
each scheduled backup must load. Editing that input later does not update the
generated repository configuration automatically. The host cron file is rendered
when application services start, including during enable or resume; editing
`BACKUP_SCHEDULE` alone does not immediately rewrite an existing cron entry.
Apply schedule changes through a planned lifecycle operation.

Once enabled, pgBackRest writes encrypted backup data and WAL directly to S3.
The host cron job triggers the full backup; no separate upload job is required.

## Prepare the image and repository

Build off-host for the host's architecture and transfer/load the resulting image:

```bash
docker build --platform linux/amd64 \
  -t lumoralingo/pgbackrest:17.11-2.58.0 deploy/self-host/postgres
docker image inspect --format '{{.Id}}' lumoralingo/pgbackrest:17.11-2.58.0
```

The Dockerfile pins the PostgreSQL 17.11 base digest and pgBackRest package.
Selection records both ref and actual image ID. Enabling verifies the existing
PostgreSQL version, postgres UID/GID and PGDATA; changing PostgreSQL major/version
is a separate upgrade procedure. Ordinary App Releases do not replace this
host runtime image. The Dockerfile is a build input, not an installed Runtime
asset. Install the new Runtime independently before configuring it.

Prepare a private dotenv file containing `AWS_ACCESS_KEY_ID`,
`AWS_SECRET_ACCESS_KEY`, `AWS_BUCKET_NAME` and `AWS_ENDPOINT_URL`, with optional
`AWS_REGION` and `AWS_SESSION_TOKEN`. Endpoints must be HTTPS origins. The region
is inferred for Tencent COS endpoints when absent, otherwise defaults to
`us-east-1`. Virtual-host addressing is used. Prefer credentials scoped to the
backup prefix. The repository needs list, read, write and delete access for
backups, WAL and expiration; do not configure a bucket-wide deletion/lifecycle
rule on a shared application bucket.

```bash
sudo chmod 0600 /private/.env.s3
sudo lumora pgbackrest configure \
  --s3-env-file /private/.env.s3 \
  --repo-path /lumoralingo/postgres-backups/your-installation-unique-id \
  --image lumoralingo/pgbackrest:17.11-2.58.0 \
  --image-id "$(sudo docker image inspect --format '{{.Id}}' lumoralingo/pgbackrest:17.11-2.58.0)" \
  --retention-days 14
```

The CLI resolves the dotenv input as data and passes it directly to the image's
renderer. It does not source it as shell code. Repository credentials and a
random encryption passphrase are stored with mode 0600 beneath
`shared/pgbackrest/config/`; directories and local backup state use 0700. Only
PostgreSQL and the offline backup tool receive these mounts. App retains its
separate media storage configuration and does not receive this repository
configuration.

Securely escrow `config/repository-passphrase`, the private repository
configuration and the host recovery configuration off-host. The encrypted
repository cannot recover its own passphrase. Configure refuses to overwrite
an existing configuration. Do not print these files, expanded Compose output or
raw storage errors into shared logs or reports.

## Optional off-host expiration (Runtime 2.4.6+)

```mermaid
flowchart LR
    P["Production: backup writer"] -->|"Backups and WAL"| R["COS repository"]
    O["Trusted machine: cleanup credentials"] -->|"Expire old backups"| R
    O -.->|"Reserve cleanup over SSH; no secrets"| P
```

Automatic expiration is **disabled by default** for new configurations:
`lumora pgbackrest configure` writes `expire-auto=n` in the generated private
`pgbackrest.conf`. `--no-auto-expire` remains accepted as an explicit choice.
To opt into automatic expiration on production, pass `--auto-expire`; production
repository credentials must then permit retention cleanup.

Run off-host cleanup regularly, manually or through a trusted-machine scheduler.
Without an expiration job, backups and archived WAL accumulate indefinitely;
`--retention-days` alone does not remove them.

Existing generated configurations are not rewritten. Retain their passphrase and
do not rerun `configure`. To disable expiration on an existing repository, an
administrator can set `expire-auto=n` in that file's `[global]` section while no
backup is running, preserving its owner and mode. The next pgBackRest invocation
reads the setting; no database restart is needed.

Disabling expiration does not itself make the repository immutable or prove that
all backup operations work without delete permission. In particular, pgBackRest
can remove files while resuming an interrupted backup independently of automatic
expiration. Qualify the provider's restricted writer policy with a full backup,
interruption/resume, WAL archiving and recovery before relying on it. Write access
can still permit overwrites; version protection or an independent protected copy
remains a separate safeguard.

Run cleanup from a trusted machine with Docker, SSH and a checkout of this
repository. Securely prepare an off-host copy of `pgbackrest.conf`, replacing
only `repo1-s3-key`, `repo1-s3-key-secret` and, if needed, `repo1-s3-token` with
separate cleanup credentials. Preserve the repository, encryption passphrase,
retention settings and stanza. Keep this file private (0600 on POSIX; restricted
ACLs on Windows). Never copy the cleanup credentials to production.

```bash
# Preview: pgBackRest expire --dry-run, without deleting repository objects.
python scripts/expire_self_host_backups.py \
  --host root@your-host --config /private/pgbackrest-cleanup.conf

# Apply the configured retention policy. Can also be invoked by an operator's scheduler.
python scripts/expire_self_host_backups.py \
  --host root@your-host --config /private/pgbackrest-cleanup.conf --yes
```

For a non-root SSH account, add `--sudo`; it uses noninteractive `sudo -n`.
SSH is noninteractive and requires an already trusted host key. The trusted
machine must have the exact PostgreSQL/pgBackRest image selected on production
loaded locally; the script does not pull or build an image automatically.

The script first reserves cleanup through `lumora pgbackrest cleanup-begin`.
Production must have a healthy matching backup and automatic expiration disabled.
The reservation blocks conflicting lifecycle operations and scheduled backups,
but does not stop App or continuous WAL archiving. Cleanup runs in a local,
read-only-filesystem container with private configuration mounted read-only and
scratch state in tmpfs. Repository/passphrase/retention fingerprints must match
production; the cleanup access-key identity must differ from the writer's.
Neither credentials nor passphrases travel over SSH.

The reservation clears only after the local cleanup container has been removed.
If the operator process or SSH connection is lost, the persistent
`shared/pgbackrest/cleanup-incomplete` reservation can remain. Normal lifecycle
operations fail closed and scheduled backups skip; status inspection remains
available. After independently verifying that the named off-host cleanup
container has stopped, an administrator may release the recorded reservation:

```bash
sudo lumora pgbackrest cleanup-end \
  --token <recorded-token> --worker-stopped --yes
```

The script reports the token and container name on failure. On production, the
private reservation file also records the token. Do not clear it merely because
a local SSH command timed out. Use pgBackRest expiration, not manual object or
bucket lifecycle deletion; backup metadata and required WAL must stay consistent.
Keep the cleanup job's credentials and schedule outside production.

## Enable and operate

After escrow and a maintenance window are arranged:

```bash
sudo lumora pgbackrest enable --passphrase-escrowed --yes
sudo lumora pgbackrest backup
sudo lumora pgbackrest status
sudo lumora pgbackrest status --check
sudo lumora pgbackrest check
```

The first enable needs a maintenance window because changing PostgreSQL's
`archive_mode` requires a server restart, and the host must select the compatible
image containing pgBackRest. The tool pauses App to avoid serving requests while
PostgreSQL restarts. It first creates the existing SQL/content safety backup,
then switches the image while preserving the data directory, initializes the
stanza and requires a first full S3 backup before restarting App and checking
health. Budget the window for that complete sequence, including safety and first
full backups, rather than only the database restart. Routine daily backups and
WAL uploads keep App running.

Failures preserve maintenance and the safety backup. An incomplete-enable marker
blocks other lifecycle commands and App startup. After correcting the cause,
repeat the same `enable --passphrase-escrowed --yes` command; the locked retry
keeps the safety backup and finishes stanza initialization and the first full
backup before clearing that marker. Inspect persistent failures before changing
runtime/database state.

The full-backup schedule uses `BACKUP_SCHEDULE`, default `0 2 * * *`. With the
feature enabled, the host cron entry invokes `pgbackrest backup --scheduled`.
It takes the lifecycle lock while keeping App running; scheduled invocations
return a visible skipped result if another lifecycle command, maintenance or
incomplete recovery is active. WAL archive-push runs inside PostgreSQL without
that host lock. PostgreSQL requests a WAL switch after 300 seconds of activity;
storage/network failure can extend the delivery delay and grow local WAL.

`status` only observes repository information and database archive state.
Only backups matching the live cluster system identifier and PostgreSQL major
count toward health. `status --check` returns nonzero when no matching backup
exists or its latest backup is older than 26 hours,
archiving is disabled, recovery is active, pending WAL is older than 15 minutes,
or the latest archive failure is newer than its success. `--quiet` suppresses
healthy output. An additional five-minute cron observation is installed.
`check` explicitly runs pgBackRest's archive round-trip check, which may switch
WAL. Safe JSON includes stable error codes and optional numeric native error
codes; raw tool errors are suppressed.

Cron output and process status are monitoring inputs. Configure an actual
notification receiver or external monitor for failures and missing checks;
this Runtime does not send QQ or webhook alerts itself. `BACKUP_SCHEDULE=disabled`
removes both entries. A skipped run is not a completed backup.

`process-max=1` limits concurrency; full backups use ordinary checkpoints.
The fourteen-day policy uses pgBackRest's time-based full retention and required
WAL retention. It is applied when expiration runs: off-host cleanup by default,
or after backups if automatic expiration was explicitly enabled. It is not a
promise of exactly fourteen retained objects or a strict storage quota. Keep bucket lifecycle/version retention compatible with the
recovery window. Backup annotations preserve the base App Release and Alembic
revision with each backup and expire with that backup.

## Export a full backup or a time target

Choose the full backup label from `status`. A restore destination must be a new
path below `BACKUP_ROOT/physical-exports`; it is separate from live PGDATA:

```bash
sudo lumora pgbackrest restore \
  --set 20261111-020000F \
  --target 2026-11-11T10:30:00Z \
  --destination /your-backup-root/physical-exports/incident-001
```

Omit `--target` to export recovery through the end of available WAL. Timestamp
targets require a timezone. The tool validates the selected backup's PostgreSQL
major and database-only annotations, downloads into `pgdata/`, and stores a
private `database-export.json` beside it. Existing/nonempty destinations are
refused. Failure preserves the new export for diagnosis. Export works while
the live database is down; it validates the local pinned tool image without
requiring the live container.

Export is not replay completion. pgBackRest writes recovery settings with
archiving disabled; time-target replay pauses at the selected timestamp. On a
separate recovery host, start that directory with the same image, private
configuration mounted at `/etc/lumora-pgbackrest:ro`, and an owned writable state
directory at `/var/lib/lumora-pgbackrest`. Use `postgres -D /restore -c
archive_mode=off -c listen_addresses=''`, mount only the export at `/restore`,
and allow repository egress. Do not attach App or mount canonical PGDATA. Keep
configuration and server output private.

Inspect `pg_is_in_recovery()`, `pg_is_wal_replay_paused()`, the actual
`alembic_version`, roles and application data. For a time target, verify both an
expected earlier transaction and an excluded later transaction. A base backup's
revision/release annotation is evidence of its starting point; replay can cross
schema changes, so inspect the resulting database rather than assuming that
annotation is the final schema. Measure replay duration and WAL delivery under
real workload before claiming RPO/RTO.

This command exports only. It does not replace current PGDATA, promote recovery,
change the selected App Release, clear incomplete recovery, or permit App
startup. Bringing recovered data back into service requires a reviewed
revision/content acceptance and the existing host recovery gates.
