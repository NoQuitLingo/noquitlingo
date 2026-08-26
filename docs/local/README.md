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
- Keep generated reports beside the design or investigation they evaluate.
- Do not treat local files as shared source of truth. Durable contracts belong in code, tests, playbooks, or tracked architecture records.
- Everything below `docs/local/` is ignored except this convention file.
