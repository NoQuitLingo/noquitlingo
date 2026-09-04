# LumoraLingo Documentation

`docs/` contains the project's maintained engineering guidance, operational runbooks, and historical design records. Current behavior is defined by application code and the matching playbook; historical plans explain why a decision was made but do not override current contracts.

## Reading Order

- New contributor: start with [Developer onboarding](guides/developer-onboarding.md).
- Changing a subsystem: find and follow its current document in [playbooks/](playbooks/). The complete agent-facing index is in [AGENTS.md](../AGENTS.md#playbook-index).
- Operating a remote transcription worker: use the [Transcription service guide](guides/transcription-service.md), then its linked deployment playbook.
- Researching a prior decision: search [plans/](plans/) by date and topic.
- Changing Context perception/Inspector architecture: read the implemented [Current Activity Context clean-cut architecture](plans/2026-08-24-current-activity-context-architecture.md).
- Continuing local, uncommitted work: inspect [local/](local/) and its initiative directories.

## Directory Guide

| Directory                | Purpose                                                                        | Source of truth?                      |
| ------------------------ | ------------------------------------------------------------------------------ | ------------------------------------- |
| [guides/](guides/)       | Concise onboarding and integration guidance.                                   | Yes, for their stated audience.       |
| [playbooks/](playbooks/) | Current implementation, testing, debugging, deployment, and operational rules. | Yes.                                  |
| [plans/](plans/)         | Dated design, implementation, and migration history.                           | Historical context only.              |
| [evals/](evals/)         | Evaluation experiments, evidence, and review artifacts.                        | Evidence for the named evaluation.    |
| [local/](local/)         | Local-only plans, generated reports, and notes grouped by initiative.          | No; never a shared source of truth.   |
| [research/](research/)   | Dated primary-source research supporting maintained guidance.                  | Evidence for the named investigation. |
| [voice/](voice/)         | Checked-in third-party API references for voice providers.                     | Provider-reference material only.     |

## Common Entry Points

- [Developer onboarding](guides/developer-onboarding.md)
- [Transcription service guide](guides/transcription-service.md)
- [Backend testing](playbooks/backend-testing.md)
- [API client](playbooks/api-client.md)
- [Frontend and mobile testing](playbooks/frontend-mobile-testing.md)
- [Internationalization](playbooks/internationalization.md)
- [Application performance benchmarking](playbooks/application-performance-benchmarking.md)
- [Visual automation verification](playbooks/visual-automation-verification.md)
- [Mobile architecture](playbooks/mobile-architecture.md)
- [Podcast runtime](playbooks/podcast-system-runtime.md)
- [Current Activity Context architecture](plans/2026-08-24-current-activity-context-architecture.md)
- [Desktop runtime and release](playbooks/desktop-runtime-release.md)
- [Desktop Linux sandbox and `.deb` release](playbooks/desktop-linux-sandbox-release.md)
- [Design tokens](playbooks/design-tokens-best-practices.md)
- [Content source library](playbooks/content-source-subscriptions-v1.md)
- [PDF runtime](playbooks/pdf-runtime.md)

Do not add a second copy of a playbook under another documentation directory. Update the canonical file in `playbooks/` and link to it instead.

Put non-versioned working material in `docs/local/<initiative>/`, grouped by initiative rather than artifact type. Keep shared contracts, tests, playbooks, and durable decisions in their normal tracked locations.
