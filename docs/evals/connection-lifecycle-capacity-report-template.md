# Connection Lifecycle Capacity Report

- Date / revision:
- Environment and host capacity:
- App processes / pool settings / PostgreSQL `max_connections`:
- Harness mode: in-process fake provider / controlled external
- Provider delay: 5 s / 30 s / 120 s
- User steps completed: 1 / 5 / 10 / 20

| Users | Core p95 | Core p99 | 5xx/transport | Queue-full max | Checkout timeout | Result |
| ----: | -------: | -------: | ------------: | -------------: | ---------------: | ------ |
|     1 |          |          |               |                |                  |        |
|     5 |          |          |               |                |                  |        |
|    10 |          |          |               |                |                  |        |
|    20 |          |          |               |                |                  |        |

PostgreSQL evidence:

- App connections by state:
- App `idle in transaction` over 1 s:
- lock waits / statement timeouts:

Runtime evidence:

- nearest `Runtime census` pool and Collocation fields:
- QueuePool or admission warnings:
- restart / OOM / swap change:

Decision:

- First failed step and reason, or highest passing step:
- Capacity/topology changes justified by evidence (if any):
- Follow-up owner and command needed to reproduce:

Do not convert the highest passing synthetic user count into a production capacity claim without production-shape host, database, and provider evidence.
