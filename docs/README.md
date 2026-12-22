# NoQuitLingo Documentation

`docs/` contains the project's maintained engineering guidance, operational runbooks, and historical design records. Current behavior is defined by application code and the matching playbook; historical plans explain why a decision was made but do not override current contracts.

## Reading Order

- New contributor: start with [Developer onboarding](guides/developer-onboarding.md).
- Domain terminology: use the [Domain glossary](../GLOSSARY.md) for the project's shared vocabulary.
- Changing a subsystem: use the [Playbook Index in AGENTS.md](../AGENTS.md#playbook-index) to load only its matching current guidance. Consult an active plan when it is the task's specification, not as default background.
- Operating a remote transcription worker: use the [Transcription service guide](guides/transcription-service.md), then its linked deployment playbook.
- Implementing managed S3 storage and optional CF delivery: read the [target design](plans/2026-09-27-s3-product-storage-design.md), then the [implementation/migration plan](plans/2026-09-27-s3-product-storage-implementation.md). Only the [standalone S3 foundation](playbooks/s3-storage-foundation.md) is implemented today.
- Researching a prior decision: search [plans/](plans/) by date and topic; check each document's status before treating it as an active target.
- Changing Context perception/Inspector architecture: read the implemented [Current Activity Context clean-cut architecture](plans/2026-08-24-current-activity-context-architecture.md).
- Continuing local, uncommitted work: inspect [local/](local/) and its initiative directories.

## Directory Guide

| Directory                | Purpose                                                                           | Source of truth?                                                                                 |
| ------------------------ | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| [guides/](guides/)       | Concise onboarding and integration guidance.                                      | Yes, for their stated audience.                                                                  |
| [playbooks/](playbooks/) | Current implementation, testing, debugging, deployment, and operational rules.    | Yes.                                                                                             |
| [plans/](plans/)         | Durable target designs, implementation/migration plans, and historical decisions. | Target specification when explicitly active; otherwise historical context, not running behavior. |
| [evals/](evals/)         | Evaluation experiments, evidence, and review artifacts.                           | Evidence for the named evaluation.                                                               |
| [local/](local/)         | Local-only plans, generated reports, and notes grouped by initiative.             | No; never a shared source of truth.                                                              |
| [research/](research/)   | Dated primary-source research supporting maintained guidance.                     | Evidence for the named investigation.                                                            |
| [voice/](voice/)         | Checked-in third-party API references for voice providers.                        | Provider-reference material only.                                                                |

## Common Entry Points

- [Developer onboarding](guides/developer-onboarding.md)
- [Transcription service guide](guides/transcription-service.md)
- [Backend testing](playbooks/backend-testing.md)
- [API client](playbooks/api-client.md)
- [Hosted usage limits and isolated acceptance](playbooks/hosted-usage.md)
- [Hosted in-app feedback](playbooks/hosted-feedback.md)
- [Dictionary entry.v2 builds and language packages](playbooks/dictionary-entry-v2-builds.md)
- [Frontend and mobile testing](playbooks/frontend-mobile-testing.md)
- [Internationalization](playbooks/internationalization.md)
- [Application performance benchmarking](playbooks/application-performance-benchmarking.md)
- [Visual automation verification](playbooks/visual-automation-verification.md)
- [Mobile architecture](playbooks/mobile-architecture.md)
- [Mobile adaptive layout: iPhone Duo, reflow and dependency patches](playbooks/mobile-adaptive-layout.md)
- [Podcast runtime](playbooks/podcast-system-runtime.md)
- [Current Activity Context architecture](plans/2026-08-24-current-activity-context-architecture.md)
- [Desktop runtime and release](playbooks/desktop-runtime-release.md)
- [Desktop Linux sandbox and `.deb` release](playbooks/desktop-linux-sandbox-release.md)
- [Design tokens](playbooks/design-tokens-best-practices.md)
- [Content source library](playbooks/content-source-subscriptions-v1.md)
- [Managed learning-content uploads](playbooks/content-upload.md)
- [PDF runtime](playbooks/pdf-runtime.md)

## Choosing Where A Document Belongs

- **Playbook:** rules or procedures the next contributor must follow. Update the
  existing subsystem playbook first; create a separate one only for a distinct
  maintained workflow, not automatically for every feature.
- **Plan:** a durable explanation of what was chosen and why, including meaningful
  alternatives, boundaries, migration strategy or acceptance criteria. Completed
  designs can stay as history; completion alone is not a reason to archive them.
- **Local document:** session checklists, exploratory findings, benchmark results,
  verification transcripts, pass counts and handoff reports. Keep these in
  `docs/local/<initiative>/`, even when their filenames contain a date or “plan”.
  A completed cleanup checklist already captured by code/tests/playbooks belongs
  here unless it preserves a distinct design decision.
- **Raw artifacts:** traces, fixture scripts and machine-readable benchmark runs
  stay in `.local/benchmarks/`; narrative investigation reports belong in
  `docs/local/`. Local material is ignored and unavailable in a fresh clone.

Before archiving, extract reusable rules into the matching playbook and preserve
any genuinely durable decision in a tracked plan. Put sanitized evidence needed
for review/release sign-off in its PR or tracker; do not create a committed plan
just to record that checks passed. Tracked guidance must not depend on ignored
reports. Do not maintain duplicate playbooks across directories.
