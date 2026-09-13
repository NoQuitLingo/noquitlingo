# Cache non-interference: architecture audit

## Product contract

**A failure of an optional saved copy must not erase content already in use.**
The open reader/Home section, disposable cache, and durable reading position are
separate owners. Bookmarks, pending mutations, explicit downloads, accounts and
backend business data are not disposable caches.

- Ordinary cache hits, age, revalidation, commit failures and repair stay invisible.
  They cannot replace a loaded screen, change its controls, reset its viewport or
  reclaim a displayed image.
- Publish one reader at its selected entry bookmark, not a temporary cached-text
  reader followed by a second interactive owner.
- Missing required content may show ordinary loading or Retry/Back. Access denial,
  account retirement, authentication expiry, exact-document replacement and failed
  durable saves retain domain-specific recovery.
- Keep freshness, new-restoration eligibility, mounted admission and authorization
  distinct. Retaining an admitted view does not renew validation timestamps,
  authentication leases or known-denied access.

## Before: maintenance could withdraw the active task

```mermaid
flowchart TB
    Home["Home cache-age timer expires"] --> Clear["Remove already loaded screen data"]
    Cache["Optional cache write fails"] --> Update["Later progress save or heartbeat triggers repair"]
    Update --> Clear
    Clear --> Bad["Home shows an error<br/>or Reader unmounts and restores again"]
```

The Reading invalidation sequence was observed on a physical device; the Home
age-triggered path was identified in code. Neither identifies the cause of the
separate native SQLite crash.

## After: repair optional copies without replacing the task

```mermaid
flowchart TB
    Using["Reading or viewing Home covers"] --> Problem["Cache age or optional persistence failure"]
    Problem --> Screen["Retain content, controls and reading position"]
    Problem --> Background["Refresh or repair quietly"]
    Background -->|Works| Saved["Saved copies usable again"]
    Background -->|Fails| Later["Bypass optional caching; retry later"]
```

Fresh validated data may update Home in place. Neither background outcome creates
an error screen, invents freshness, or changes the reader's chosen cursor.

## Architectural findings and decisions

### Optional persistence is not authoritative withdrawal

Combining uncertain optional commits with failed explicit clears allowed a later
progress/statistics refresh to become an ALL-domain hard invalidation, including
unrelated reader and media owners.

Keep `degradedStorageScopes` separate from `blockedStorageScopes`. Refresh, repair
and withdrawal have explicit meanings; missing intent still fails closed.
`mode: "repair"` fences physical JSON generations without withdrawing mounted
snapshots, restarting reads or reclaiming held image leases. It cannot discharge
an unresolved authoritative clear or denial.

### Validated content must not await optional persistence

Network success previously waited for a cache commit deadline before becoming
usable. Publish validated, current-runtime data first; persist best-effort under
bounded generation and retirement fences. Durable bookmark/outbox writes remain
required business operations.

Disk restoration gets a 100 ms head start, then network may run in parallel. Late
disk data cannot replace a completed network result. The two-second storage
deadline is not permission to delay successful network publication. The head-start
budget still requires native device-distribution qualification.

Pagination reserves monotonic head revisions during the storage read, not after
an optional commit ACK. Keep live lineage, durable generation CAS and tail
invalidation independent of publication; missing validators are not permission
to relax admission.

### One visible lifecycle, not a cache-provenance reader

Reading and Sentence Study used temporary cached-body renderers before mounting
their interactive owners. Required entry preparation now precedes one reader
publication. Study/Review keep their live gates; later decoration or refresh must
not reselect the cursor.

Use the Query-owned lifecycle rather than parallel snapshot stores;
`useClientReadModel` is a Query adapter. Home retains admission metadata, not a
second copy of content. Valid empty results and current Desktop overlays remain
normal admitted states. Cold failures, requested missing pages, provider jobs,
access restrictions and failed business saves still need their own recovery.

### Native admission is not native completion

An outer JS deadline could consider work started while it was still queued behind
a native transaction. One bounded executor per database path owns opening,
pragmas, SQL and failed-initialization cleanup, including across Fast Refresh.
Queued work can expire or cancel before admission. Started work keeps its slot
until native completion and cleanup; a UI timeout cannot authorize an overlapping
transaction or connection close.

Keep application-ID checks, generation CAS, projection/quota bounds and existing
journal/finalization policy. Desktop/PDF IPC carries serializable reservations and
scope fences, not renderer AbortSignals or executable admission guards.

### Failed withdrawal needs fresh-start admission coverage

An interface-level counterexample showed that an in-memory failed-clear fence
alone cannot prevent a fresh owner from restoring old disk data. This is not proof
of an application-level authorization bypass: startup admission and document-access
owners must be included. Failed-authoritative-withdrawal/restart remains an open
acceptance obligation, not something optional cache deletion can establish.

### Cache age is not an active-screen expiry

A Query age timer could discard Continue data and fabricate an unavailable error
without a failed HTTP request. Remove that active-view lifetime coupling. Keep
admitted list prefixes and media leases through age and transient failure;
detached/new owners must still validate restoration eligibility. Do not turn
Home's short freshness interval into polling or extend authentication admission.

## Owner flow

```mermaid
flowchart TB
    Read["Live read owner"] -->|bounded restore| Disk[("Disposable cache")]
    Read -->|fetch or revalidate| Network["Backend"]
    Disk -->|candidate| Gate["Admission, identity and response checks"]
    Network -->|response| Gate
    Gate -->|publish before optional commit| Task["Visible task owner"]
    Bookmark[("Durable bookmark and outbox")] -->|selected entry| Task
    Gate -. best-effort persistence .-> Queue["Bounded storage executor"]
    Queue --> Disk
    Queue -->|failure| Repair["Quiet bypass or repair"]
    Repair --> Disk
    Authority["Revocation, auth expiry<br/>or document replacement"] --> Recovery["Domain recovery"]
    Recovery --> Task
```

Persistence health has no arrow that empties the UI. Late completions and repaired
storage still pass identity/admission fences. Explicit cache-management actions
must name their disposable scope and retained business data.

## Acceptance contract

| Scenario                                                         | Required result                                       |
| ---------------------------------------------------------------- | ----------------------------------------------------- |
| Cache hit or delayed restoration                                 | One normal reader at the selected bookmark            |
| Network success, stalled/failed optional commit                  | Content publishes without waiting for the write       |
| Ready reader, unrelated failed write, progress save or heartbeat | Same reader owner, controls and viewport              |
| Loaded Home crosses restoration age; refresh fails               | Retain admitted cards/covers/empty state quietly      |
| Internal repair                                                  | No unrelated screen or media withdrawal               |
| Late write after clear/retirement                                | No obsolete-generation repopulation                   |
| Failed authoritative clear followed by restart                   | No resurrection through optional storage              |
| Account A→B→A or document replacement                            | Old replies, writes and ordinal anchors remain fenced |
| Cache clear                                                      | Preserve bookmarks, outboxes and explicit downloads   |
| Missing required content or failed durable save                  | Direct localized recovery                             |

Verify composed owners, not just isolated failure branches: adversarial shared
ordering tests; mounted reader/list/media identity assertions; real
IndexedDB/Electron/Expo storage lifecycles; and physical-device/actual-Electron
outage, idle and restart journeys. Development shells and standard green gates
are not substitutes for release-artifact or opt-in acceptance.

## Open qualification

- The original missing-table failure subtype and `exsqlite3_finalize` SIGSEGV are
  unresolved. Preserve original database/crash evidence; do not rerun crashing
  probes, wipe personal data, or claim that executor changes prove a native fix.
- Fresh-start admission after failed authoritative withdrawal, broader native
  fault/idle coverage, and remaining player/status failure classification remain
  open. Optional refresh failure must not hide missing required state.
- Web plain-text and actual Electron restoration/offline failures remain tracked
  in [Local-first Reading](2026-09-14-local-first-reading-progress.md). This cache
  change does not reclassify them as passing.
