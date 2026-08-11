---
name: DB Explain Analyze
description: Windows-first runbook for reproducible PostgreSQL EXPLAIN ANALYZE using the app's SQLAlchemy config, with local/prod pitfalls and profiling templates.
---

# DB Explain Analyze

> **Purpose**: Run reproducible PostgreSQL `EXPLAIN ANALYZE` for backend endpoints without getting blocked by missing CLI tools, PowerShell quoting, or schema assumptions.

## When To Use

Use this playbook when an API endpoint is slow and you need to determine whether the bottleneck is in PostgreSQL, query shape, missing indexes, row volume, or response serialization.

## What This Covers

- Fast-start workflow for endpoint-to-SQL profiling
- Windows PowerShell commands that work in this repo
- Local DB connectivity through `app.config.settings.DATABASE_URL`
- Representative-user selection for user-scoped queries
- `EXPLAIN (ANALYZE, BUFFERS)` templates for one or many queries
- How to verify new indexes on tiny local tables
- Payload-size checks for large JSON/text columns
- Pitfalls encountered while profiling `unfamiliar-items` and `content/player/podcast`

## Core Rules

1. Confirm the exact DB target before profiling.
2. Run `EXPLAIN (ANALYZE, BUFFERS)` only on read-only SQL.
3. Measure the query first; do not assume the DB is the bottleneck.
4. If the local DB is tiny, do not over-interpret `Seq Scan` plans.
5. Separate DB time from Python model-building and HTTP serialization time.

## Quick Start

### 1. Confirm the configured DB target

Do not assume shell env is populated. In this repo, `uv run python` plus `app.config` will still load `.env`.

```powershell
$code = @'
from app.config import settings

url = settings.DATABASE_URL
print(url.split('://', 1)[0])
print(url.rsplit('@', 1)[-1] if '@' in url else url.split('://', 1)[-1])
'@
$code | uv run python -
```

### 2. Verify connectivity

```powershell
$code = @'
import asyncio
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from app.config import settings

async def main():
    engine = create_async_engine(settings.DATABASE_URL)
    async with engine.connect() as conn:
        result = await conn.execute(text('select 1'))
        print(result.scalar())
    await engine.dispose()

asyncio.run(main())
'@
$code | uv run python -
```

Expected output: `1`

### 3. Make sure schema is current before comparing plans

```powershell
uv run alembic current
uv run alembic upgrade head
```

This matters when the suspected optimization depends on newly added indexes.

## Why This Workflow Uses Python Instead Of `psql`

In this workspace, `psql` was not installed. The reliable path was:

1. Read `settings.DATABASE_URL` from `app.config`
2. Create an async SQLAlchemy engine with `create_async_engine`
3. Run raw SQL through `text(...)`
4. Feed the script over stdin with a PowerShell here-string

This avoids local machine dependency drift and matches the backend's real DB config.

## PowerShell Pattern That Actually Works

Avoid complex `uv run python -c "..."` for multiline async code or SQL containing quotes. It is easy to break with parser errors.

Use this pattern instead:

```powershell
$code = @'
import asyncio
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from app.config import settings

SQL = "SELECT 1"

async def main():
    engine = create_async_engine(settings.DATABASE_URL)
    async with engine.connect() as conn:
        rows = await conn.execute(text(SQL))
        for row in rows:
            print(row[0])
    await engine.dispose()

asyncio.run(main())
'@
$code | uv run python -
```

## Profiling Workflow

### Step 1. Trace the endpoint to the actual SQL shape

Before running anything:

1. Identify the router and service path.
2. Extract the exact `SELECT` queries or ORM query shapes.
3. If the endpoint is user-scoped, pick a representative user and content id.

### Step 2. Find a representative user

For user-scoped learning queries, rank users by relevant row counts first.

```powershell
$code = @'
import asyncio
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from app.config import settings

SQL = '''
select u.email, u.id,
       coalesce(s.cnt,0) as slr_cnt,
       coalesce(v.cnt,0) as vocab_cnt,
       coalesce(r.cnt,0) as review_cnt,
       coalesce(m.cnt,0) as mastery_cnt,
       (coalesce(s.cnt,0)+coalesce(v.cnt,0)+coalesce(r.cnt,0)+coalesce(m.cnt,0)) as total_cnt
from users u
left join (select user_id, count(*) cnt from sentence_learning_records group by user_id) s on s.user_id = cast(u.id as text)
left join (select user_id, count(*) cnt from vocab_learning_logs group by user_id) v on v.user_id = cast(u.id as text)
left join (select user_id, count(*) cnt from sentence_review_items group by user_id) r on r.user_id = cast(u.id as text)
left join (select user_id, count(*) cnt from user_mastered_lexical_items group by user_id) m on m.user_id = cast(u.id as text)
order by total_cnt desc
limit 10
'''

async def main():
    engine = create_async_engine(settings.DATABASE_URL)
    async with engine.connect() as conn:
        rows = await conn.execute(text(SQL))
        for row in rows:
            print('|'.join(str(value) for value in row))
    await engine.dispose()

asyncio.run(main())
'@
$code | uv run python -
```

### Step 3. Run one or many plans in one pass

```powershell
$code = @'
import asyncio
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from app.config import settings

QUERIES = [
    ('query_name', "EXPLAIN (ANALYZE, BUFFERS) SELECT ..."),
    ('query_name_2', "EXPLAIN (ANALYZE, BUFFERS) SELECT ..."),
]

async def main():
    engine = create_async_engine(settings.DATABASE_URL)
    async with engine.connect() as conn:
        for name, sql in QUERIES:
            print(f'===== {name} =====')
            rows = await conn.execute(text(sql))
            for row in rows:
                print(row[0])
            print()
    await engine.dispose()

asyncio.run(main())
'@
$code | uv run python -
```

## Index Verification On Tiny Local Tables

If local tables are very small, PostgreSQL may still prefer `Seq Scan` even after the correct index exists. That does not mean the index is useless in production.

To confirm index eligibility only:

```powershell
$code = @'
import asyncio
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from app.config import settings

SQL = "EXPLAIN SELECT ..."

async def main():
    engine = create_async_engine(settings.DATABASE_URL)
    async with engine.connect() as conn:
        await conn.execute(text('SET enable_seqscan = off'))
        rows = await conn.execute(text(SQL))
        for row in rows:
            print(row[0])
    await engine.dispose()

asyncio.run(main())
'@
$code | uv run python -
```

Use this only to answer: "Does the new index match the filter/order shape?"

Do not use it to claim real runtime speedups.

## Payload Size Checks For Large JSON/Text Rows

If endpoint SQL looks cheap but the request is still slow, inspect payload size next.

```powershell
$code = @'
import asyncio
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from app.config import settings

SQL = '''
select id,
       coalesce(json_array_length(transcript_segments), 0) as segment_count,
       coalesce(pg_column_size(transcript_segments), 0) as transcript_segments_bytes,
       coalesce(pg_column_size(transcript_text), 0) as transcript_text_bytes
from podcast_episodes
where transcript_status = 'completed'
order by coalesce(pg_column_size(transcript_segments), 0) desc
limit 5
'''

async def main():
    engine = create_async_engine(settings.DATABASE_URL)
    async with engine.connect() as conn:
        rows = await conn.execute(text(SQL))
        for row in rows:
            print('|'.join(str(value) for value in row))
    await engine.dispose()

asyncio.run(main())
'@
$code | uv run python -
```

Then measure raw fetch cost separately:

```sql
EXPLAIN (ANALYZE, BUFFERS)
SELECT transcript_segments, transcript_text
FROM podcast_episodes
WHERE id = <episode_id>
```

If this is still cheap, the likely remaining bottlenecks are Python object construction, Pydantic serialization, or network transfer.

## Endpoint-Specific Templates

### `GET /api/vocabulary/unfamiliar-items`

This endpoint is not a single SQL query. It aggregates three user-scoped evidence sources, filters them through explicit mastery, then merges, sorts, and slices in Python.

Profile these source queries individually:

```sql
EXPLAIN (ANALYZE, BUFFERS)
SELECT word_clicks, phrase_clicks, source_type, source_id, sentence_text, updated_at
FROM sentence_learning_records
WHERE user_id = '<user_id>'
ORDER BY updated_at DESC
LIMIT 3000;

EXPLAIN (ANALYZE, BUFFERS)
SELECT word, source_type, source_id, context_sentence, created_at
FROM vocab_learning_logs
WHERE user_id = '<user_id>'
ORDER BY created_at DESC
LIMIT 3000;

EXPLAIN (ANALYZE, BUFFERS)
SELECT highlighted_items, source_id, sentence_text, enrolled_at
FROM sentence_review_items
WHERE user_id = '<user_id>'
ORDER BY enrolled_at DESC
LIMIT 3000;

EXPLAIN (ANALYZE, BUFFERS)
SELECT item_type, canonical_text, updated_at
FROM user_mastered_lexical_items
WHERE user_id = '<user_id>';
```

Related index expectations:

- `sentence_learning_records`: `idx_slr_user_updated`
- `vocab_learning_logs`: `idx_vocab_log_user_created_id` (`user_id`, `created_at`, `id`), which also supports deterministic keyset pagination
- `sentence_review_items`: `idx_sentence_review_user_enrolled`
- `user_mastered_lexical_items`: `idx_mastered_lexical_items_user`

Interpretation note:

- Even if all four SQL plans are fast, the endpoint can still be slow because the expensive part may be Python aggregation, mastery projection, dedupe, sorting, or response serialization.

### `GET /api/content/player/podcast/{episode_id}`

Profile both the main fetch and the user state lookup:

```sql
EXPLAIN (ANALYZE, BUFFERS)
SELECT pe.*, pf.*, ues.*
FROM podcast_episodes pe
JOIN podcast_feeds pf ON pe.feed_id = pf.id
LEFT JOIN user_episode_states ues
  ON ues.episode_id = pe.id AND ues.user_id = '<user_id>'
WHERE pe.id = <episode_id>;

EXPLAIN (ANALYZE, BUFFERS)
SELECT *
FROM user_episode_states
WHERE user_id = '<user_id>' AND episode_id = <episode_id>;
```

If both are cheap, measure transcript payload size and endpoint serialization next.

## Local Reality Check Queries

Use this to understand whether local data volume is representative at all:

```powershell
$code = @'
import asyncio
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from app.config import settings

SQL = '''
select
  (select count(*) from sentence_learning_records) as slr_total,
  (select count(*) from vocab_learning_logs) as vocab_total,
  (select count(*) from sentence_review_items) as review_total,
  (select count(*) from user_mastered_lexical_items) as mastery_total,
  (select count(*) from user_episode_states) as ues_total
'''

async def main():
    engine = create_async_engine(settings.DATABASE_URL)
    async with engine.connect() as conn:
        row = (await conn.execute(text(SQL))).first()
        print('|'.join(str(value) for value in row))
    await engine.dispose()

asyncio.run(main())
'@
$code | uv run python -
```

If totals are tiny, local plans can only validate correctness and index compatibility, not production latency.

## Pitfalls We Hit And How To Avoid Them

### 1. `psql` may not exist locally

Symptom:

- `Get-Command psql` fails

Use the SQLAlchemy/`uv run python` path instead.

### 2. Shell `DATABASE_URL` can be unset even though the app still works

Symptom:

- `$env:DATABASE_URL` is empty

Do not stop there. `app.config.settings.DATABASE_URL` may still load from `.env` and be the real source of truth.

### 3. PowerShell quoting breaks multiline `python -c`

Symptom:

- `ParserError`
- `SyntaxError`
- unterminated string or missing `)` errors

Use a here-string and pipe to `uv run python -`.

### 4. `users` table uses `id`, not `user_id`

Symptom:

- `column u.user_id does not exist`

Use `users.id`.

### 5. Learning-domain tables store `user_id` as text

When joining `users` to learning tables, use:

```sql
... on some_table.user_id = cast(u.id as text)
```

### 6. Tiny local tables keep choosing `Seq Scan`

This is normal. Verify index eligibility with `SET enable_seqscan = off`, but do not use that result as a runtime claim.

### 7. Target episode may not have completed transcript data

Symptom:

- `transcript_segments` is `NULL`

Pick a completed row first, or guard with `coalesce(...)` in payload-size queries.

### 8. Cheap SQL does not prove a cheap endpoint

If `EXPLAIN ANALYZE` is sub-millisecond but the endpoint is still slow, the real cost is likely in one of:

- Python aggregation
- JSON normalization
- Pydantic model construction
- response serialization
- network transfer

## Interpretation Checklist

After running the plans, answer these in order:

1. Is the slow endpoint actually DB-bound?
2. Which exact query is slow?
3. Is the planner missing an obvious index?
4. Is row count high enough for local plans to mean anything?
5. Is the expensive part actually outside the DB?

## Recommended Output Format

When reporting findings, separate them into:

1. DB target used
2. Representative user/content ids
3. `EXPLAIN ANALYZE` results per query
4. Payload size measurements if relevant
5. Conclusion: DB bottleneck vs app-side bottleneck
6. Lowest-risk next step
