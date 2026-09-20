---
name: Post-Change Verification
description: Guidelines for automatically verifying code changes before notifying the user.
---

# Post-Change Verification Skill

> **Purpose**: Ensure AI automatically verifies code changes before notifying the user.

## When to Trigger

**Trigger this skill**: After completing code changes, **before** calling `notify_user`.

## Core Principles

- 🎯 **Scope local checks to changed behavior** - Don't do unrelated full-site testing
- 📦 **Verify the full release delta** - A deployment includes every unshipped commit, migration, generated artifact, and configuration change in the candidate, not only the current task
- 🧠 **Use multimodal flexibly** - Like a real engineer, decide what needs visual verification
- ⚡ **Fast feedback loop** - If something breaks, fix it before telling the user

## Release Delta And Cross-Client State

Before production deployment, compare the observed production release/revision with the candidate and enumerate the complete delta. If any included migration is destructive or changes the meaning of persisted state, follow the [Production Migration Continuity Gate](database-management.md#production-migration-continuity-gate) against a recent verified production backup and assert user-visible before/after invariants.

When one client writes state that another client consumes, verify that real boundary at least once—for example, Web/Mobile mutation -> backend persistence or migration -> extension refresh. Independent unit suites and mock-backed E2E can all pass while the integrated user workflow is broken.

## Self-host Release Changes

For `deploy/self-host/`, `scripts/self_host_*`, the image builder, or production
deploy tooling, run the focused contracts and shell checks from
[Single-host Deployment](self-host-release.md#verification). Run the Linux-only
manifest update, Runtime installer, lifecycle lock, and rollback tests under WSL
or a Linux host.

If image construction or archive output changed, build and validate a real
descriptor, load the final gzip archive, and compare loaded image IDs with its
manifest. If first install, restore, HTTPS, protected mounts, or Runtime layout
changed, also exercise the lifecycle on a clean disposable Linux host. This
clean-host check is a pre-release gate, not a step repeated by every ordinary
internal deployment. Ordinary deployment also does not run a duplicate remote
update dry-run.

## Verification Steps

For frontend/mobile changes, first choose the relevant automated layer from [Frontend And Mobile Testing](frontend-mobile-testing.md). Use this post-change flow for health checks and manual visual/interaction verification that automated tests do not cover.

For multi-state or cross-platform visual acceptance, follow [Visual Automation Verification](visual-automation-verification.md). Keep the simple route screenshot below for one-off checks that do not need a capture matrix.

### Step 1: Wait for HMR (3 seconds)

Give Vite and the backend time to reload after file changes.

### Step 2: Health Check (Always Do This)

```bash
# Call the health check endpoint
curl https://localhost:8000/api/verify/health
```

**Check the response:**

- `status: "healthy"` → Continue to next step
- `status: "unhealthy"` → Read the `summary` and `frontend_errors`/`backend_errors`, fix the issues, then re-verify

### Step 3: Visual Verification (When Needed)

**Do this when:**

- ✅ You modified UI components (`.jsx`, `.css`)
- ✅ You changed layouts or styling
- ✅ You added new pages or modified routes

**Skip this when:**

- ❌ Pure backend logic changes
- ❌ Utility functions or helpers
- ❌ Configuration files
- ❌ Tests only

**How to verify:**

1. Use Chrome DevTools MCP to navigate to the affected page
2. Take a screenshot
3. Look at the page snapshot - does it look correct?
4. Check for: blank pages, error text, broken layouts

### Step 4: Interaction Verification (When Needed)

**Do this when:**

- ✅ You modified button click handlers
- ✅ You changed form submissions
- ✅ You updated navigation flows

**How to verify:**

1. Use Chrome DevTools `click` and `fill` tools
2. Simulate the user interaction
3. Verify the expected result happens

### Step 5: Performance Verification (When Needed)

When a change addresses route latency or a slow interaction:

1. Capture before and after timings against the same semantic ready condition. For Mobile UI latency, use a painted milestone; Router, store, and native state timestamps are supporting evidence only.
2. Prefer an existing Desktop route performance scenario; add a small scenario when the journey will be reused.
3. Retain the sanitized JSON report when the result matters to the issue or review.
4. Treat real remote measurements as diagnostic evidence, not a required PR gate.
5. Convert the identified root behavior into a deterministic test or controlled-fixture budget whenever possible.

See [Mobile React Profiler](mobile-react-profiler.md) for painted Mobile latency, [Desktop E2E Automation](desktop-e2e-automation.md) for the Desktop scenario contract, and [Chrome MCP Performance And E2E](chrome-mcp-performance-e2e.md) for browser trace-based attribution.

### Unified Audiobook Changes

Audiobook changes can cross backend persistence, browser storage, Electron,
native playback, and account admission. Use the domain-specific commands in
[Backend Testing](backend-testing.md),
[Frontend And Mobile Testing](frontend-mobile-testing.md), and
[Desktop Runtime](desktop-runtime-release.md), then run the complete gate for
the final touched area. Native background and visual acceptance remain separate
from deterministic unit and integration coverage.

## Page Inference Rules

Infer which page to verify based on the files you changed:

| File Pattern                               | Page to Verify    |
| ------------------------------------------ | ----------------- |
| `apps/web/src/components/reading/*`        | `/reading`        |
| `apps/web/src/components/sentence-study/*` | `/sentence-study` |
| `apps/web/src/components/review/*`         | `/review`         |
| `apps/web/src/components/performance/*`    | Check via route   |
| `app/api/routers/review.py`                | `/review`         |
| `app/api/routers/reading.py`               | `/reading`        |
| `app/services/*.py`                        | Health check only |

## Decision Tree

```
Change completed
     │
     ▼
[Always] Call /api/verify/health
     │
     ├── status: unhealthy ──► Fix errors, re-verify
     │
     └── status: healthy
           │
           ▼
     Is this a UI change?
           │
     ┌─────┴─────┐
     │           │
    Yes          No
     │           │
     ▼           ▼
  Screenshot   Done ✅
  + Check
     │
     ▼
  Looks OK?
     │
  ┌──┴──┐
  │     │
 Yes    No
  │     │
  ▼     ▼
Done ✅ Fix it
```

## Example Usage

### Backend-only change (e.g., fixing a service function)

```
1. Wait 3 seconds
2. GET /api/verify/health → healthy
3. Done ✅ (no visual verification needed)
```

### Frontend UI change (e.g., fixing a button layout)

```
1. Wait 3 seconds
2. GET /api/verify/health → healthy
3. Navigate to /review
4. Take screenshot
5. Screenshot shows button correctly positioned → Done ✅
```

### Change that broke something

```
1. Wait 3 seconds
2. GET /api/verify/health → unhealthy
   - frontend_errors: ["Cannot read property 'map' of undefined"]
3. Analyze error → Fix the code
4. Wait 3 seconds
5. GET /api/verify/health → healthy
6. Done ✅
```
