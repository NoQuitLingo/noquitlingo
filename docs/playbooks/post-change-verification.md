---
name: Post-Change Verification
description: Choose change-scoped checks and release gates before final handoff.
---

# Post-Change Verification

Use this playbook after changes and before commit, handoff, or push. Choose evidence
for the **complete touched area**, not a fixed sequence of health checks and
screenshots. The test commands and platform-specific procedures live in
[Frontend And Mobile Testing](frontend-mobile-testing.md),
[Backend Testing](backend-testing.md), and the relevant domain playbooks.

## Choose The Verification Layer

1. Inspect the final diff and identify changed behavior, affected clients, and
   boundaries (API, persistence, native runtime, generated artifacts, release
   tooling). Preserve unrelated dirty-worktree changes; do not claim they were
   verified by checks scoped to this task.
2. Prefer the smallest focused tests and static checks that reliably cover the
   changed behavior and affected boundaries. Full suites are costly and are not
   the default; widen to package, cross-client, or full gates only when
   broad/shared impact, uncertain coverage, or an explicit request warrants it.
   Keep testing proportionate to risk. Avoid redundant cases, tedious low-value
   assertions, and over-engineered fixtures when existing coverage is sufficient.
   Use the commands in `AGENTS.md` and the testing playbooks as needed. When a
   broader gate is needed, run it once over the final commit range before handoff
   or push, not after every intermediate commit. Pre-commit feedback alone is
   not proof of adequate coverage.
3. Add runtime or manual acceptance only for boundaries automated checks cannot
   establish. Verify the changed behavior and relevant error/empty/loaded states,
   not just that the app starts. If a required runtime is unavailable, report the
   missing check rather than treating a mock or a health probe as equivalent.
4. Report the commands run, their results, the user-visible checks performed,
   and any unverified boundary or blocker. Do not silently skip a failing test.

- **Documentation only:** `git diff --check`; validate edited links, commands,
  and claims against their current owners. No backend or browser is needed solely
  for a docs edit.
- **Backend/API or database:** exercise the request/persistence path; use
  PostgreSQL-specific tests for PostgreSQL-only behavior. The default pytest
  gate uses SQLite.
- **Web/Mobile/shared logic:** use the appropriate unit, DOM, or native-component
  layer; add browser or device acceptance for runtime-only behavior.
- **Desktop IPC, sidecar, or packaging:** run the applicable
  [Desktop smoke/E2E gates](desktop-runtime-release.md); a browser-only check
  does not cover Electron.
- **Self-host release/runtime:** follow
  [Single-host Deployment verification](self-host-release.md#verification) for
  the changed release boundary.

Pre-commit runs focused checks only: formatting, applicable static checks,
changed or related tests in their owning runner, and targeted security or
browser contracts. It never automatically runs the combined frontend suite,
a whole Web/Mobile test suite, all Playwright journeys, or the backend pytest
suite. Shared/configuration/deletion and breaking catalog changes flag broader
verification: run the appropriate gate on the final revision in CI or on the
integration runner before handoff. A green hook is not that result.

Plain edits or additions to existing locale catalogs get catalog parity and
generator checks against the Git index. Removing a key, changing a structured
message, or changing locale/namespace membership also triggers consumer
typechecks. A mixed UI + catalog commit gets both sets of checks. The product
copy guard reads changed UI source from the index; CI and guard-rule changes
still scan the whole product. Other related tests read the working tree.

## Language core and the Chrome extension

Run `pnpm hooks:install` once per main checkout. Keep the extension at
`../noquitlingo-browser-extension` or set `NOQUITLINGO_EXTENSION_DIR` to its root.
Install both workspaces' dependencies first. The extension itself still builds
standalone; it never reads a sibling checkout at runtime or in its own CI.

1. After changing language rules, run `uv run python scripts/generate-language-core.py`.
   Run `pnpm language:sync-extension` from this repository. It packs clean
   working sources, refreshes the extension's checksum-named archive and lock
   when needed, and runs focused extension tests. The package includes the
   root `LICENSE` and any package README. A failed verification restores the
   previous pin. The command never stages or commits.
2. Review and **commit the extension first**: include the old archive removal,
   new archive, `package.json`, and `pnpm-lock.yaml` together. If the published
   contents are unchanged, no extension commit is necessary.
3. Stage the main changes, including any generated outputs. The pre-commit
   check (`pnpm language:check-extension`) builds from the **main Git index**
   and reads the **extension HEAD**, not its working tree or staging area.
   If it fails, check partial staging and the selected sibling branch. A local
   commit is not evidence that either repository has been pushed or released.

## Recover Interrupted Verification

An interrupted agent or launcher is not necessarily an interrupted command. Before
rerunning, inspect the exact command's saved exit result, stdout/stderr, source
identity and any still-running owned process. Reuse completed evidence only when
it covers the current inputs; missing receipts remain unverified. After an
interrupted commit, inspect HEAD, the index and the hook log before retrying so a
completed commit is not duplicated. Keep failed and partial attempts separately.

When a broader gate fails after focused checks pass, diagnose that failure rather
than bypassing the gate. Distinguish a product defect from a fixture or environment
problem. A delayed-read test must still hold the read path the product actually
uses after an optimization; preserve assertions before and after releasing it.
For simulated restarts, verify both timer cleanup and virtual-clock continuity so
queue expiry does not depend on the real execution date. Run the affected tests,
then complete the required gate without weakening expectations.

## Live Runtime And UI Checks

When verifying against a running backend, use its **actual configured origin**.
`GET /api/verify/health` is an optional diagnostic for database connectivity and
recent errors, not a universal gate or proof that a feature works. It normally
requires authentication; unauthenticated access is allowed only when both
`DEBUG` and `DEBUG_PUBLIC_HEALTH` are enabled. A healthy result does not replace
an API or user-workflow assertion, and an unavailable local server is not a
failure of a docs-only or unit-only check. Wait for the actual loaded state
rather than an arbitrary HMR delay. See [Log Bridge](log-bridge.md) for the
backend and development-frontend diagnostic boundaries.

For UI behavior, exercise the affected entry path and interaction, then assert
an observable result. For layout or rendering changes, check the relevant
viewport/device and states (loading, error, empty, settled) when applicable;
inspect relevant runtime/console and network failures. Screenshots are useful
for visual claims, but not required for every code change. Choose the actual
platform—browser, native Mobile, or Electron—rather than inferring a route from
source filenames or substituting Chrome for a native runtime. Use
[Visual Automation Verification](visual-automation-verification.md) for
multi-state or cross-platform visual acceptance.

Batch routine actions when possible and use the results the tool already returns.
Check again only when the outcome is unclear and affects the next step. After a
submission times out, read back its result before deciding whether to retry.

For performance changes, compare the same user journey, readiness signal, and
cache profile before and after. Keep remote measurements diagnostic unless a
controlled regression budget exists; see
[Application Performance Benchmarking](application-performance-benchmarking.md).

## Manual Testing Handoff

Leaving an app open for the user is different from a completed experiment's
restoration. Do so only when explicitly requested. Verify the installed artifact
against the current application sources, open the intended isolated package or
profile, and confirm the visible starting screen. Record what was left running,
what remains to restore, and the recovery procedure. Preserve unrelated apps,
services and routing; do not silently switch the user's normal installation.

If temporary installation or launch changes require restoration, retain only the
necessary allowlisted private backups until it is complete; expose neither their
contents nor credentials in the report. Keep the experiment's restored-state
receipt unchanged and record the later manual handoff separately. Before reusing
an artifact after source or history changes, recheck the relevant build inputs;
documentation-only changes need no rebuild. Save the new check separately rather
than rewriting an old receipt. Report the last verified state rather than assuming
the user has kept it unchanged during manual testing.

## Release Delta And Cross-Client State

Before a production release, compare the **observed production release and
revision** with the candidate and enumerate all unshipped code, migrations,
generated artifacts, and configuration—not just the current task. For destructive
or data-semantic migrations, rehearse against a verified recent production
backup and compare user-visible before/after invariants; follow the
[Production Migration Continuity Gate](database-management.md#production-migration-continuity-gate).
Fresh-database tests or migration round trips alone are insufficient.

If a change affects state written by one client and consumed by another,
verify the real writer → backend → reader boundary at least once. Independent unit suites and mock-backed E2E
cannot prove that persistence, migration, and refresh work together. For
example, verify a Web/Mobile mutation reaches the browser extension's refreshed
view when that boundary changes.

Self-host image/archive and host-layout changes have additional pre-release
checks in [Single-host Deployment](self-host-release.md#verification); a clean
host lifecycle check is not repeated on every ordinary internal deployment.
For unified Audiobook changes, choose affected backend, Web/Mobile, Desktop,
and native playback checks from the linked testing and runtime playbooks rather
than treating one platform's green gate as cross-platform evidence.

## Session Self-Evolution Audit

Before each commit or handoff, including a session that ends without a commit,
review the whole session trajectory: decisions, failed approaches, surprising
boundaries, and verification. Distill only **verified, reusable** rules,
patterns, or short SOPs that would help the next task in the same domain. The
audit is required; a new note is not. Keep the three outputs distinct:

- **Case report:** the problem, evidence, attempted fixes, negative results,
  verification and limits belong in Git-ignored `docs/reports/`; link to raw
  evidence instead of embedding logs or sensitive data.
- **Local insight:** reusable but provisional lessons belong in the indexed
  self-evolution notes, not a chronological progress log.
- **Playbook:** approved durable procedures belong with their maintained owner.
  Link to that owner and reconcile superseded local guidance instead of copying
  the same rule across all three layers.

Keep unresolved hypotheses labelled in the case report rather than promoting
them into operating rules.

- If the finding is new, add it to a domain Markdown file under the Git-ignored
  `docs/local/self-evolution/` directory and add searchable domain keywords and
  a link in its `README.md` index. Consolidate with existing domain notes
  instead of creating a file per task.
  Keep sensitive data, credentials, and raw evidence out of these notes.
- On later work in that domain, read the indexed local notes if present, but
  check them against current code and maintained playbooks. Ignored files are
  unavailable in a fresh clone and are never the project's source of truth.
- If a local rule belongs in maintained docs, propose the exact rule and its
  destination to the user and **ask permission before promoting it**. Only after
  approval update the relevant playbook (and a brief `AGENTS.md` pointer if
  needed), then remove or reconcile the superseded local note. Do not make
  tracked guidance depend on this ignored directory.
