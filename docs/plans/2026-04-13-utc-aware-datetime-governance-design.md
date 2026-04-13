# UTC-Aware Datetime Governance Design

Date: 2026-04-13
Status: Approved
Owner: Backend

## Context

The backend currently mixes multiple datetime semantics across storage and application code:

- database sessions enforce UTC at the connection level in `app/core/db.py`
- several migrations already moved selected columns to `TIMESTAMP(timezone=True)`
- many ORM columns still use naive `TIMESTAMP`
- application code still mixes `datetime.utcnow()` with `datetime.now(timezone.utc)` / `datetime.now(UTC)`
- multiple services implement their own local datetime normalization helpers

This inconsistency already caused a production `500` in `/api/vocabulary/usages` when Python attempted to compare aware and naive datetimes during ranking.

The problem is systemic, not limited to one endpoint. Any service that aggregates timestamps from multiple sources can hit the same class of failure or produce silent ordering drift.

## Goals

- Establish one repository-wide rule for server-side instants.
- Remove mixed naive/aware comparison risk across active service paths.
- Align ORM definitions, application writes, and serialization semantics.
- Preserve historical timestamp meaning during migration instead of reinterpreting data blindly.
- Add regression coverage so future code cannot silently reintroduce mixed semantics.

## Non-Goals

- Do not change user-facing product behavior beyond fixing incorrect ordering and crashes.
- Do not redesign analytics or timezone-display APIs.
- Do not introduce a large temporal abstraction layer or external library.
- Do not treat all timestamp columns identically when historical write semantics differ.

## Decision

Use one canonical rule for server-side instants:

- storage: `TIMESTAMP(timezone=True)` / `TIMESTAMPTZ`
- Python runtime: aware UTC `datetime`
- creation: `datetime.now(UTC)` via shared helper
- serialization: ISO 8601 values that retain UTC offset semantics
- comparison/sorting: normalize to UTC-aware semantics before ordering across heterogeneous sources

Naive UTC is rejected as the long-term contract because it remains fragile at Python boundaries, keeps API semantics ambiguous, and conflicts with the repository's existing migration direction.

## Why This Direction

### Option 1: Keep naive UTC and patch comparison sites

Pros:

- smallest short-term change set
- low migration effort

Cons:

- does not eliminate future aware values entering from already-converted columns or external parsing
- keeps API semantics ambiguous
- repeats the current pattern of scattered local fixes

### Option 2: Standardize on UTC-aware instants end-to-end

Pros:

- matches database/session contract already present in the repo
- matches prior timestamp migration direction
- prevents both hard failures and subtle ordering drift
- gives a clear rule for future development

Cons:

- requires coordinated ORM, migration, and service updates
- requires care when converting historical naive data

### Option 3: Leave storage mixed and normalize only in service aggregation code

Pros:

- less migration work

Cons:

- long-term cognitive burden stays high
- every new aggregation path must remember local normalization
- contract remains incoherent

Option 2 is the recommended and approved direction.

## Scope

### In Scope

- shared datetime utility for UTC-aware creation and normalization
- ORM conversion of server-side instant columns to `TIMESTAMP(timezone=True)`
- Alembic migrations grouped by historical source semantics
- service and router updates to stop writing naive datetimes
- service comparison/sorting updates where mixed-source ordering can occur
- focused regression tests for mixed aware/naive handling and migration-safe behavior
- long-term memory documentation update for timestamp contract

### Out of Scope

- frontend display timezone redesign
- replacing all legacy documentation examples outside active contracts
- introducing timezone-aware domain types for durations or local calendar dates

## Storage Strategy

Not every historical naive column can be converted with the same assumption.

Migration batches must classify columns into groups:

1. Historical local-wall-clock server writes
2. Historical UTC-semantic writes
3. Newer low-risk or already-partially-aware domains

Each migration must explicitly document the source timezone assumption for every converted column.

## Application Strategy

Introduce a single shared helper module for datetime handling. It should own:

- `utc_now()`
- `ensure_utc_datetime()`
- `normalize_instant_for_ordering()`
- optional ISO parsing helpers where ordering uses serialized timestamps

Services should stop defining ad-hoc normalization helpers unless a domain has a truly different contract.

## High-Risk Active Paths

The following areas currently have direct or structural mixed-datetime risk and must be corrected as part of this work:

- `app/services/learning/vocabulary_usage_pipeline.py`
- `app/services/learning/unfamiliar_items_pipeline.py`
- `app/services/content/source_subscription_downloads.py`
- `app/services/content/continue_items_service.py`
- `app/services/learning/review_service.py`
- `app/services/learning/review_command_service.py`
- `app/services/learning/user_activity_service.py`
- `app/services/content/podcast_playback_state_service.py`

Additionally, all active write paths that still use `datetime.utcnow()` should be updated to the shared UTC-aware helper.

## Testing Strategy

### Unit Tests

- aware + naive ordering in vocabulary usages
- aware + naive comparisons in unfamiliar items aggregation
- helper behavior for `None`, naive UTC, and aware UTC values

### Integration Tests

- `/api/vocabulary/usages`
- `/api/vocabulary/unfamiliar-items`
- continue-item sorting and similar aggregate outputs

### Migration Verification

- verify converted columns preserve intended instants for both `Asia/Shanghai`-interpreted history and UTC history

## Risks

- historical timestamp reinterpretation can silently shift data if a column is assigned the wrong source timezone assumption
- large ORM changes can create mismatches if migration and model updates are not shipped together
- mixed JSON/string timestamp paths can still drift if not normalized before ordering

## Mitigations

- migrate in explicit batches with per-column rationale
- keep helper behavior minimal and centralized
- add regression tests for all known mixed-source aggregation paths
- update long-term memory so new code does not regress to naive writes

## Acceptance Criteria

- server-side instant columns in active domains use `TIMESTAMP(timezone=True)`
- new application writes use UTC-aware datetimes
- mixed aware/naive sorting no longer crashes in active aggregation paths
- API outputs preserve correct timestamp semantics
- focused tests covering affected domains pass
- memory docs explicitly state the UTC-aware contract
