# Autonomous Verification System Design

> **Goal:** Make AI agents verify code changes automatically and reduce reliance on manual checks.

## Problem Statement

The original AI coding workflow lacked a consistent verification habit after changes:

- the agent did not proactively verify completed work;
- users had to inspect changes manually and report defects;
- verification did not consistently cover compile errors, runtime errors, regressions, and UI defects.

## Solution Overview

```text
complete code changes -> run verification skill -> pass -> notify user
                              |
                              v
                            fail -> fix -> verify again
```

## Core Components

| Component                | Path                                      | Priority | Description                                   |
| ------------------------ | ----------------------------------------- | -------- | --------------------------------------------- |
| **Verification skill**   | `docs/skills/post-change-verification.md` | P0       | Requires verification before task completion  |
| **Health-check API**     | `app/api/routers/verify.py`               | P0       | Aggregates frontend and Backend error signals |
| **Log-reader extension** | `app/services/log_collector.py`           | P0       | Exposes recent errors                         |
| **CLAUDE.md update**     | Add the skill reference                   | P0       | Makes the verification workflow discoverable  |

---

## Detailed Design

### 1. Verification Skill

**Path:** `docs/skills/post-change-verification.md`

**Trigger:** After completing a task and before notifying the user.

**Core principles:**

- Verify only the scope affected by the current change instead of running every possible check.
- Choose multimodal verification intelligently, as a human engineer would.

**Steps:**

1. **Wait for HMR for three seconds** so Vite and the Backend can finish reloading.
2. **Run the quick health check**, always calling `GET /api/verify/health`.
   - Inspect errors from the last 60 seconds.
   - Continue when none exist.
   - When errors exist, determine whether they relate to the current change.
3. **Run visual verification when appropriate** through Chrome DevTools MCP.
   - Use it for UI components, styles, and layout changes.
   - Skip it for Backend-only logic, utility functions, and configuration-only changes.
   - Inspect only affected pages rather than taking screenshots of the entire site.
4. **Run interaction verification when appropriate.**
   - Use it for buttons, forms, navigation, and other user flows.
   - Skip it for static content and read-only presentation changes.

**Infer scope without a configuration file:**

- use changed file paths to infer affected pages;
- a change under `frontend/src/components/reading/*` maps to `/reading`;
- a change to `app/api/routers/review.py` maps to `/review`;
- a change under `app/services/*.py` normally needs health and focused tests but no visual check.

---

### 2. Health-Check API

**Path:** `app/api/routers/verify.py`

**Endpoint:** `GET /api/verify/health`

**Response:**

```python
class HealthCheckResult(BaseModel):
    status: Literal["healthy", "unhealthy"]
    timestamp: str

    # Frontend errors read from unified.log for the last 60 seconds
    frontend_errors: list[LogEntry]

    # Recent Backend HTTP 500 responses
    backend_errors: list[dict]

    # System status
    db_connected: bool
    vite_healthy: bool

    # Summary
    error_count: int
    warning_count: int
```

Implementation notes:

- read entries from the last 60 seconds of `logs/unified.log`;
- retain `level=error` and `level=warn` entries;
- check database connectivity;
- return one aggregated result.

---

### 3. Log-Reader Extension

**File:** `app/services/log_collector.py`

**New method:**

```python
def get_recent_errors(seconds: int = 60) -> list[LogEntry]:
    """Return error and warning log entries from the preceding interval."""
    # Read the log file and filter error/warn entries by timestamp.
```

---

## Verification Flow

```text
┌─────────────────────────────────────────────────────┐
│                  AI code change                     │
└──────────────────────┬──────────────────────────────┘
                       v
┌─────────────────────────────────────────────────────┐
│          Skill requires verification                │
│       after task completion, before notify          │
└──────────────────────┬──────────────────────────────┘
                       v
          ┌────────────┴────────────┐
          v                         v
┌─────────────────────┐   ┌─────────────────────┐
│ Quick health check  │   │ Visual/interaction  │
│ /api/verify/health  │   │ Chrome DevTools     │
│ compile/runtime     │   │ behavior and UI     │
└─────────┬───────────┘   └─────────┬───────────┘
          │                         │
          └────────────┬────────────┘
                       v
┌─────────────────────────────────────────────────────┐
│                 Evaluate results                    │
│  all pass -> notify user                            │
│  failure  -> analyze, fix, and verify again         │
└─────────────────────────────────────────────────────┘
```

---

## Implementation Order

1. Extend `log_collector.py` with `get_recent_errors()`.
2. Create the `verify.py` router and `/api/verify/health` endpoint.
3. Create `docs/skills/post-change-verification.md`.
4. Add the skill reference to `CLAUDE.md`.

---

## Design Decision: No Static Page Configuration

### Why Not `pages.yaml`?

| Problem                | Impact                                       |
| ---------------------- | -------------------------------------------- |
| High maintenance cost  | Every new page requires a configuration edit |
| Selectors become stale | UI refactors invalidate them                 |
| Fragile file mappings  | Directory changes break the mapping          |

**Alternative: dynamic inference and judgment**

- infer related pages from directory conventions;
- use multimodal reasoning to decide whether a page looks and behaves correctly;
- prioritize error signals such as `console.error` and blank pages.

---

## Success Criteria

- [ ] Agents verify code changes automatically without a manual reminder.
- [ ] Compile and runtime errors are found before users are notified.
- [ ] Critical pages receive visual verification capable of detecting UI defects.
- [ ] Agents attempt a repair and repeat verification after a failure.
