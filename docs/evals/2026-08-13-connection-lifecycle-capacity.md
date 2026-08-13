# Connection Lifecycle Capacity Report — 2026-08-13

- Revision: working tree based on `9204e38f`
- Environment: Windows local, in-process ASGI, fake Collocation provider
- Harness database: temporary SQLite `QueuePool`, capacity 1, observed maximum checkout 1
- Admission: 4 active, 8 queued, 5-second queue wait, whole-request `429` with `Retry-After: 5`
- Run duration: 2 seconds per step; unfinished fake-provider work is intentionally cancelled as harness status `499`

## Concurrency sweep

Provider delay was 5 seconds.

| Users | Core p95 |  Core p99 | 5xx/transport | Queue-full max | Checkout timeout | Result                                |
| ----: | -------: | --------: | ------------: | -------------: | ---------------: | ------------------------------------- |
|     1 | 14.81 ms |  18.96 ms |         0.00% |        0.00 ms |                0 | Pass                                  |
|     5 | 29.57 ms |  38.32 ms |         0.00% |        0.00 ms |                0 | Pass                                  |
|    10 | 34.49 ms |  51.59 ms |         0.00% |        0.00 ms |                0 | Pass                                  |
|    20 | 73.86 ms | 109.38 ms |         0.00% |      106.26 ms |                0 | Pass; 270 intentional `429` responses |

## Slow-provider sweep

Five users and pool capacity 1 were held constant.

| Provider delay | Core p95 | Core p99 | 5xx/transport | Checkout timeout | Result |
| -------------: | -------: | -------: | ------------: | ---------------: | ------ |
|            5 s | 29.57 ms | 38.32 ms |         0.00% |                0 | Pass   |
|           30 s | 29.26 ms | 36.57 ms |         0.00% |                0 | Pass   |
|          120 s | 23.08 ms | 36.15 ms |         0.00% |                0 | Pass   |

## PostgreSQL evidence

- PostgreSQL 16 ran in an isolated disposable Docker container.
- With an application pool size of 1, the slow Collocation lifecycle test observed no application connection left `idle in transaction` while a second database request completed.
- Two independent `ImageGenerationService` instances raced on one cache key; both callers received the committed winner and the database retained exactly one row.
- Migration rehearsal started at `e4b8c2d7f1a9` with three duplicate derived-cache rows. Upgrade to `f7c3a9d1e5b8` retained the oldest non-empty image, reduced duplicate key groups to zero, installed `ux_generated_images_word_context`, and rejected a duplicate insert.
- Downgrade restored `ix_generated_images_word_context`; a second upgrade to head succeeded.

## Decision

- All planned synthetic steps passed the core-request latency and error budgets.
- At 20 users, finite admission rejected excess provider work while core database traffic remained responsive. This is the intended overload protocol, not a capacity failure.
- No pool-size or deployment-topology change is justified by this local evidence.
- The report's `harness_environment` fields are authoritative for the injected test pool. `runtime_metrics` also includes the process default engine and therefore has a separate declared scope.
- These synthetic results validate lifecycle isolation; they are not a production capacity claim. PostgreSQL and production evidence are recorded separately during rollout.
