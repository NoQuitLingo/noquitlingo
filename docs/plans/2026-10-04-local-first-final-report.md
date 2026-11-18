# Product local-first — final source delivery report

> **Historical source-delivery snapshot.** The execution ban and unexecuted
> statements below describe delivery through `5c445c5e3`, not the current state.
> The user subsequently authorized Desktop/integration execution and scoped fixes.
> See [the executed Desktop qualification report](2026-10-04-local-first-desktop-qualification.md)
> for that stage and [the later cross-platform qualification report](2026-10-06-local-first-final-qualification.md) for subsequent results.
> Desktop checks pass, but full Shared/backend suites remain red. The user
> subsequently requested a local commit of the qualification fixes and report;
> the change range is still **not release-qualified**.

## Verdict

**Source delivery, not a qualified release.** The remaining requested source
integration, boundary tooling, regression sources and maintenance documentation
have been authored for the existing `feat/product-local-first` branches. The user
explicitly chose **source changes only** and **local commits**. No push, PR, merge
or deployment is authorized or performed.

No tests, test collection, typecheck, lint, formatter, build, services, device
checks, migrations, gates, or `git diff --check` ran. There are no passing runtime
results to report. Test sources, static generation, source inspection and local
Git commits are different evidence categories.

Application task directory: `C:/work/lumoralingo-local-first`.
Paired Worker task directory: `C:/work/lumoralingo-content-delivery-local-first`.
The original checkout and other sessions' commits were not modified/imported.
All inherited task edits, including source deletions and untracked domain/test
files, were preserved in this delivery.

## Local delivery identities

Application baseline: `1fe497ba85ef90d6c3323719314886b1f36a03e6`.
This continuation starts after `007d054edcbe130960565345bab1abce3024a81f`.
The six earlier application source commits are:

| Commit      | Source slice                                   |
| ----------- | ---------------------------------------------- |
| `7435e6749` | Plan/inventory                                 |
| `2e40131af` | Durable repositories/adapters                  |
| `1e50eb153` | Native retained account admission              |
| `e52698029` | Approved revision-bound content retention      |
| `09fd8df40` | Catalogs and Reading preparation               |
| `007d054ed` | Activity/statistics journal and reconciliation |

Worker baseline: `84406b7`; earlier source commit: `452bd92` (v3 retention).

<!-- DELIVERY-COMMITS -->

| Repository    | Commit                        | Source slice                                                                                          |
| ------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------- |
| Application   | `dd099f5e2`                   | Durable backend command/annotation replay, retained projections, API contracts and regression sources |
| Application   | `83f024cfd`                   | Shared feature journals, preparation, PDF compatibility and local identity fences                     |
| Application   | `c594150ba`                   | Retained client integration, native PDF admission, authoritative UI recovery and locales              |
| Application   | `cee7e0d85`                   | Finite AST ownership/coverage tooling, fixture sources and CI wiring                                  |
| Paired Worker | `c9ea5f8`                     | Local Profile response variance and coordinated retained v3 fixture/regression sources                |
| Application   | Report-containing branch HEAD | Maintenance playbooks, synchronized handoff/execution and this final report                           |

This continuation delivers **five application commits and one paired Worker
commit**, including the final documentation commit. Both branches remain
`feat/product-local-first`. Qualification is deferred for the entire final commit
range, not only for the last documentation commit.
<!-- /DELIVERY-COMMITS -->

The final documentation commit is the branch HEAD containing this report. Hooks
are intentionally deferred with the inherited per-command
`-c core.hooksPath=.local/deferred-hooks` setting; this is not a verification gate.
No remote state was changed.

## What was completed in source

### Remaining-domain journals and replay (inherited source preserved/delivered)

- Favorites/playlists, Notes, wordbooks/mastery/highlights, frozen preference
  batches, prepared learning/review evidence and distinct Podcast Clip evidence
  have explicit durable owners and exact replay identities/receipts.
- Notes acquisition/edit/failure shares one checkpoint fence; conflicts preserve
  bodies. Vocabulary publishes complete wordbook revisions and preserves earlier
  state on malformed/partial acquisition. The retired Web local lookup writer is
  removed rather than kept as a parallel journal.
- Learning replay binds account/domain/target/content/policy versions and exact
  predecessors. Server domain owners derive Ratings and due dates. Reading and
  Sentence Review stay distinct from legacy Podcast episode Review and Clip FSRS.
- Clip restoration retains exact ordered server selections, session/operation
  audio pins, finite playback leases and persisted retry backoff. Limits remain
  100 prepared Clips per queue, three foreground acquisitions, 16 MiB per asset,
  128 MiB / 256 files per account. Capacity and interrupted native playback are
  not qualified by these source contracts.
- Reading/Study prepare separate block/sentence representations, bounded recent
  neighborhoods, fair persisted rotation and essential images. A final image
  check is local-only. Checkpoints describe readiness observations, not permanent
  byte leases. Reading Review reuses that material owner.
- Independent-connection PostgreSQL regression source records the intended
  Reading/Clip lock order, exact receipts and online/local completion races.
  It has not run; SQLite fixtures do not qualify PostgreSQL locking.

### PDF completion

- The standalone annotation protocol preserves integer history, client UUIDs,
  exact PDF revisions and tombstones. Effect, receipt and Desktop outbox commit
  atomically. Additive Alembic `71dad3e50918` → `82ebe4f61029` corresponds to
  Local-Only ledger revisions 25/26. No schema upgrade was executed.
- Native PDF now has explicit leased v1 versus retained-local v2 admission.
  Retained entry accepts no bearer and has no expiry timer or invented future
  deadline. Cache, bookmark, preview and annotation bridges share the admission
  helpers while retaining finite operation deadlines, bounds and native/session
  identity fences. Native business SQLite owns annotation writes; no WebView
  IndexedDB journal or HTTP mutation fallback was added.
- Historical read parsing is separate from strict new-create validation. Original
  text, long exact selectors and all geometry are preserved within the 1 MiB
  record / 20,000-element retained bounds. New creates remain limited to 4096
  characters and 256 geometry elements. Capacity failure cannot truncate history,
  overwrite originals or advance a failed sweep. The bridge retains its 512 KiB
  character envelope bound; the normalized search index alone is capped.
- Shared PDF UI observation subscribes to local commits and rereads the domain
  projection. A late create reply cannot resurrect a newer delete; old
  activation/revision reads and writes cannot publish into a new owner.
- Existing highlight UI has pending/conflict/restricted status and direct
  refresh/reload recovery with fixed capacity copy. Recovery remains reachable
  without a selection. Normal pending saves stay quiet; refreshing highlights
  does not reload PDF.js. All 15 authored UI locales carry the recovery keys.
- Async assertion mismatches and old locale-dependent manifest fixture keys were
  corrected. Regression source includes true SQLite file/IndexedDB close/reopen,
  retained multi-day admission, capacity preservation, empty restrictions and
  read/write interleavings. None of it has been executed.

### Auth and caller lifetime cleanup

`captureLocalAdmissionGuard()` now fences already-admitted local identities
separately from `captureRuntimeGuard()` for HTTP credentials/provider work.
Ordinary credential expiry does not strand persistent PDF/Reading/Study ports,
local journals, activity, completed text/voice or retained Clip playback. Both
fences retire on account/storage/origin changes, removal/logout/revocation and
A→B→A. Cache/store epochs, exact documents and domain permission checks remain
mandatory; the local guard is not authorization.

Missing bearer defers bound retained-enabled native account HTTP and host-owned
PDF HTTP before any request, rather than allowing cookie authority or treating
an anonymous 401 as retained-content withdrawal. Tokenless host-owned Desktop
Local-Only without a native renewal handler remains valid. Credential expiry
keeps the same native renewal handler installed through asynchronous token
removal; explicit renewal is bounded and correlated.

Reading/Study caller publication and failure paths compare the captured immutable
cache admission, not only a scope string. Retired Reading loads dispose temporary
bookmarks before publication. Native TOC success/error/settlement and shared
preparation/pending observations fence old activations. Local-only completed
text/voice close/reopen and account retirement regression sources were added.

### Cache, delivery and Unicode corrections preserved

- Persistent `needsRevalidation` retains marked revision bodies/validators during
  refresh, including SQLite/IndexedDB reopen and Desktop/PDF forwarding. Original
  validation times remain unchanged; a valid replacement/304 clears the marker.
  Explicit clear, denial and repair keep their separate meaning.
- Worker/backend exact Vary includes Local Profile. Router response-start
  finalization preserves only approved 200/206/304 retention, including lazy
  streaming errors. Paired synthetic signed fixtures use the production header
  owner. No Worker deployment, signature verification run or real-header gate
  occurred in this continuation.
- Delivery opt-in/tickets remain **v3**, public descriptors/authority **v1**,
  retention marker **v1**, signing context `lumoralingo:content-delivery:ed25519:v2`.
- The lexical artifact records Python **3.13**, Unicode **15.1.0**, and **297**
  casefold exceptions. Actual JS/Hermes NFKC/lowercase parity remains unqualified.
- Desktop directory paging is a 2000-name keyset with complete/partial/unavailable
  states. Cleanup needs a complete inventory; unavailable is not deletion. Each
  call still enumerates the directory, so this is not a bounded native scan.

## Coverage and legacy boundaries

The source registry has 19 features. `scripts/local-data-inventory.mjs` binds
policy/preparation/command/platform declarations to regression-source targets and
limitations. `scripts/local-data-boundaries.mjs` reads the actual registry literals
without executing app code. Every row below is **registered source; qualification
NOT RUN**, not an assertion that its test source passes or its native journey works.

| Feature              | Durable/delegated source owner                      | Deliberate limitation                                      |
| -------------------- | --------------------------------------------------- | ---------------------------------------------------------- |
| Navigation           | Catalog and existing domain cursor projections      | Matching saved cursors only                                |
| Library              | Entities, membership, verified open targets         | Partial pages are not a complete remote set                |
| Reading              | Directory/material + existing bookmark/outbox       | Prepared text/images only                                  |
| Podcast              | Feed/episode metadata + existing playback/downloads | Metadata does not imply audio                              |
| Podcast lists        | Favorites/playlists journal                         | Separate from physical transfers                           |
| Audio content        | Catalog/transcript + existing audio downloads       | Only owned available audio plays                           |
| Visual Reading       | Revision-bound manifests/raster/completed OCR       | PDF.js bytes and WebView shell are separate                |
| Saved results        | Dictionary/completed-text owners                    | No provider generation or modal conversation replay        |
| Vocabulary           | Mastery/highlights/complete wordbooks               | Actual Unicode runtime parity pending                      |
| Content Notes        | Versioned Notes journal                             | No new native Notes UI implied                             |
| PDF annotations      | Exact-revision highlight journal/native port        | Retained budgets; no cold PDF shell promise                |
| Learning             | Prepared evidence/receipts + domain scheduling      | Bounded prepared queues; stale basis conflicts             |
| Podcast Clips        | Clip evidence + retained short audio                | Full server selection/budgets/native playback pending      |
| Activity             | Stable-ID exact-receipt journal                     | Rebuilt Android timing owner required                      |
| Statistics           | Immutable aggregate/exact-inclusion snapshots       | Known coverage only; DST/precision pending                 |
| Voice practice       | Final text/history                                  | Cloud sessions/speech generation remain live               |
| Preferences          | Existing preference/settings journals               | No second outbox                                           |
| Content imports      | Existing originals/upload queue                     | File reselection/server processing remain capability-owned |
| Account capabilities | Auth-owned native retained binding                  | Not network/billing/admin/provider authority               |

The AST guard checks explicit consumer roots plus new owned-feature/annotation
files, follows relative helpers and re-exports, recognizes type-only imports and
rejects raw storage/transport, unsafe namespaces and computed imports. Delegated
seams and owner transport symbols are finite exact-file records, not directory
exemptions. It is a maintainability guard, not a JavaScript security sandbox or
an exhaustive whole-codebase dataflow review.

Six legacy exceptions remain explicitly owned with removal criteria in the
inventory: Web Reading workspace; Web Sentence Study workspace; native Reading
route; both mixed PDF renderers; and the exact pre-local-port Mobile Clip bearer
fallback. Their guarded read-model/annotation seams are covered; the mixed whole
routes are not claimed fully migrated. No new helper inherits an exemption.

Authored commands (all unexecuted):

```bash
pnpm local-data:boundaries
pnpm local-data:coverage
pnpm local-data:coverage:check
pnpm local-data:check
```

The combined check is wired into `pnpm test:ci` and security-guardrails CI.
Maintenance playbooks and the execution/handoff documents now reflect these
owners, PDF/auth admission, migrations and Desktop inventory safety.

## What actually ran

Only these pure i18n artifact generators ran in this continuation, both exit 0:

```bash
node packages/i18n/scripts/generate-message-keys.mjs
node packages/i18n/scripts/generate-catalog-registry.mjs
```

Output: 4477 message keys; 15 locales; 17 namespaces. No `--check`, formatter,
API generation, Unicode generation or ticket regeneration ran in this continuation.
Earlier schema/ticket/Unicode generation is recorded as historical evidence in the
handoff. Read-only source/Git inspection and local staging/commits are not tests.

All scoped Trivial agents completed. Full results were consumed and actual source
changes inspected. One UI agent declined without editing; the parent implemented
that work. No agent is still running. The self-evolution audit produced no new
executed reusable learning, so no memory note was written.

## Historical qualification backlog — permission subsequently granted

This was the source-delivery backlog. The latest qualification report records
which checks have since run and the unresolved failures; this list does not
assert that those checks are still unexecuted or that all remaining execution is
authorized. Production deployment still requires separate authorization.

1. **Source gates:** run the new AST/coverage/fixture checks; `pnpm check:api-types`,
   `pnpm typecheck`, the shared/API suites, `pnpm test:ci`, and the full Web
   bootstrap/E2E-sensitive gate `./scripts/test.ps1 -Full`. Correct and report any
   failures; do not quarantine or silently drop obsolete-looking tests.
2. **Backend and PostgreSQL:** run the backend fast gate and actual integration
   tests for Reading/Clip locks, exact receipts, PDF atomicity/UUID races and
   online/local writer interleavings. Rehearse the entire observed production
   migration interval using a recent verified production backup, with historical
   annotations/receipts and before/after user-visible invariants. Also upgrade a
   populated Local-Only store through revision 26. Fresh SQLite fixtures are not
   substitutes.
3. **Paired Worker:** run its pinned tests/types and v3 signed-fixture parity,
   exact real Vary/retention, no-store control/error, GET/HEAD 200/206/304, renewal,
   fallback and lazy-stream failure cases. Review coordinated backend/Worker/client
   cutover before any deployment.
4. **Desktop:** run `pnpm test:desktop:smoke` and `pnpm test:desktop:e2e`, then
   packaged Remote and Local-Only ordinary-population journeys using real
   Electron SQLite/private files, sidecar lifecycle and process restart with
   internet blocked. Externally served development assets are not packaged-shell
   qualification. Exercise keyset inventory and incomplete/unavailable cleanup.
5. **Mobile:** rebuild the supported non-debuggable native shell; exercise real
   SQLite/private files, admission beyond the old lease, ordinary preparation,
   process kill/restart without Metro/debugger, interrupted writes, audio pins and
   whole server Clip selection. Qualify native Android timing and PDF bridges.
6. **Cross-domain journeys:** every coverage row needs its local journey or an
   explicitly supported limitation. Include Home/Library/Continue/known-next
   Reading entries, deep local pagination, locale changes, midnight/DST statistics,
   millisecond precision/exact inclusion, lost/out-of-order receipts, failed local
   commits/capacity, account A→B→A, logout/removal/revocation, corrupt/missing bytes
   and real writer→backend→other-client consumption.
7. **PDF boundary:** separately qualify cold WebView shell delivery and interactive
   PDF.js full/Range bytes; retained raster previews and saved annotations do not
   establish those capabilities. Browser interruption still has no new offline
   application-shell guarantee. Exercise real conflict/restriction/capacity UI.
8. **Unicode/build provenance:** compare Python 3.13/Unicode 15.1 artifact behavior
   with actual browser/Node/Hermes normalization; record exact candidate commits,
   builds, devices and natural-population/commit milestones. Preserve failed runs.

Only after these gates should publishing/linked PRs be considered, with separate
user authorization. The original plan's acceptance/completion boxes remain open
where they require executed native, packaged, database or cross-client evidence.
