# Local Documentation Workspace

`docs/local/` is the single home for repository-local documents that users and agents need during ongoing work but that should not be committed.

Organize material by initiative:

```text
docs/local/YYYY-MM-DD-topic/
  README.md
  notes-YYYYMMDDTHHMMSSZ.md
```

## Folder and file naming

- When you create a folder under `docs/local/`, including any nested folder, add a
  `README.md` that starts with Obsidian YAML frontmatter (between `---` lines).
  Set `description` to one short sentence explaining the folder's purpose and
  `created` to the creation date. Add or refresh `updated` when the README
  changes. Use `YYYY-MM-DD` for these dates. Keep the README short and use it
  as the folder's index.
- Name initiative folders `YYYY-MM-DD-topic`. Use the UTC creation date for new
  folders. When dating an existing initiative, use the latest modification date
  of its original notes or artifacts, not the date the folder was organized.
  If cleanup changed the modification time, use the original file's creation
  date instead. Leave shared reference, backup, and tool paths unchanged.
- Before editing or renaming an undated local Markdown note, read its filesystem
  last-modified time. Convert it to UTC, append it as `-YYYYMMDDTHHMMSSZ` before
  `.md`, and record it in the note's YAML frontmatter, for example
  `updated: 2026-12-06T10:15:00Z`. A copy or restore may have changed that time.
  Keep the names of `README.md` and already-dated notes unchanged. Check and
  update links when renaming a note.

## What belongs here

- `docs/local/self-evolution/` is the cross-session exception: its README indexes domain keywords to provisional guidance files. It remains local and non-authoritative; see [post-change verification](../playbooks/post-change-verification.md#session-self-evolution-audit).
- Keep exploratory findings, execution checklists, benchmark summaries and verification reports beside the investigation they belong to. Mark historical snapshots so old “remaining problems” are not mistaken for current findings.
- Keep raw traces, replay fixtures and machine-readable benchmark runs in `.local/benchmarks/`; link or name them from the initiative's report instead of moving large artifacts here.
- Before moving a tracked report here, preserve its reusable rules in the existing playbook and update tracked inbound links. Shared docs must not require an ignored report to understand the contract.
- Do not treat local files as shared source of truth. Durable contracts belong in code, tests, playbooks, or tracked architecture records. See [documentation placement](../README.md#choosing-where-a-document-belongs).
- Everything below `docs/local/` is ignored except this convention file.
