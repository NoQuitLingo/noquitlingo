---
name: Database Management
description: Guide for database operations including migrations and history using Alembic.
---

# Database Management

This skill covers common database maintenance tasks using Alembic.

## Migration Commands

```bash
# Initialize/migrate database to the latest version
uv run alembic upgrade head

# Create a new migration after modifying SQLAlchemy models
# The --autogenerate flag automatically detects schema changes
uv run alembic revision --autogenerate -m "description_of_changes"

# Downgrade the database by one version
uv run alembic downgrade -1

# View migration history (current and past revisions)
uv run alembic history
```

## Production Migration Continuity Gate

Treat a production upgrade as the complete interval from the observed production revision to the target revision, not as only the migration written for the current task.

Before applying any destructive migration or migration that reinterprets user data:

1. Record the observed production revision and enumerate every revision through the target; inspect all of them, including older unshipped commits already present on the release branch.
2. Define before/after invariants at the user-visible boundary, such as row counts and representative identities, API projections, ownership, progress, mastery exclusions, or downloadable assets. A migration matching its design document is not sufficient if the design breaks an existing workflow.
3. Create or select a verified current production backup, restore it into a disposable PostgreSQL database, and capture the pre-upgrade invariants.
4. Upgrade that restored database to the exact candidate revision, then compare the same invariants. Fresh-database tests, SQLite tests, schema checks, and upgrade/downgrade round trips prove mechanics but do not prove production-data continuity.
5. For state shared across clients, run the real writer-to-reader journey against the upgraded copy or a production-like environment—for example, Web/Mobile writes state, the backend migrates/projects it, and the browser extension refreshes it. Mock backends remain useful gates but cannot replace this check.
6. Require explicit owner approval for any intentional loss of user-visible state and prepare a tested recovery path before deployment. Never make the live database the first full-data migration test.
7. Remove disposable databases and temporary exports after recording sanitized evidence; retain the verified source backup according to the normal backup policy.

See [Post-Change Verification](post-change-verification.md#release-delta-and-cross-client-state) and [Single-host Deployment](self-host-release.md#build) for the release-level trigger.

## Common Issues

**Alembic `NotNullViolationError`**
If adding a non-nullable column to an existing table fails:

- **Fix**: Always add `server_default='...'` to `op.add_column` for non-nullable columns in the generated migration script.
