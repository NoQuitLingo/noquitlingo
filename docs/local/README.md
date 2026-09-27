# Local Documentation Workspace

`docs/local/` is the single home for repository-local documents that users and agents need during ongoing work but that should not be committed.

Organize material by initiative:

```text
docs/local/<initiative>/
  README.md
  design.md
  context-coverage.md
  notes.md
```

- Keep one short `README.md` in each initiative directory as its index.
- `docs/local/self-evolution/` is the cross-session exception: its README indexes domain keywords to provisional guidance files. It remains local and non-authoritative; see [post-change verification](../playbooks/post-change-verification.md#session-self-evolution-audit).
- Keep exploratory findings, execution checklists, benchmark summaries and verification reports beside the investigation they belong to. Mark historical snapshots so old “remaining problems” are not mistaken for current findings.
- Keep raw traces, replay fixtures and machine-readable benchmark runs in `.local/benchmarks/`; link or name them from the initiative's report instead of moving large artifacts here.
- Before moving a tracked report here, preserve its reusable rules in the existing playbook and update tracked inbound links. Shared docs must not require an ignored report to understand the contract.
- Do not treat local files as shared source of truth. Durable contracts belong in code, tests, playbooks, or tracked architecture records. See [documentation placement](../README.md#choosing-where-a-document-belongs).
- Everything below `docs/local/` is ignored except this convention file.
