---
name: update-content-sources-json
description: Use when updating remote reading source indexes (Economist/New Yorker/Atlantic/Wired) and discover index JSON for upload.
---

# update-content-sources-json

Automates generation of upload-ready source JSON files using GitHub tree scanning.

## When to Use

- You need latest `source-awesome-english-ebooks-*.json` files.
- You need `github-discover-sources.json` updated in the same run.
- You want to avoid manual EPUB URL collection.

## Inputs

- Upstream repo: `hehonghui/awesome-english-ebooks`
- Branch: `master`
- Local working dir: repo root
- Optional env: `GITHUB_TOKEN` (recommended to avoid API rate limits)

## Commands

Run from repo root. These commands auto-scan upstream GitHub tree and update JSON files.

```bash
# Phase 1: Generate JSON (fast, no download)
uv run python scripts/generate_source_json.py \
  --source-id awesome-english-ebooks-01_economist \
  --source-title "Awesome English Ebooks - Economist" \
  --source-description "Weekly Economist EPUB index" \
  --item-title-prefix "The Economist" \
  --author "The Economist" \
  --tags "economist,weekly" \
  --source-output source-awesome-english-ebooks-01_economist.json \
  --items-url "https://raw.githubusercontent.com/AHGGG/e-economist-github-source/refs/heads/master/source-awesome-english-ebooks-01_economist.json" \
  --github-owner hehonghui \
  --github-repo awesome-english-ebooks \
  --github-ref master \
  --github-path-prefix 01_economist \
  --discover-input github-discover-sources.json

uv run python scripts/generate_source_json.py \
  --source-id awesome-english-ebooks-02_new_yorker \
  --source-title "Awesome English Ebooks - New Yorker" \
  --source-description "New Yorker EPUB index" \
  --item-title-prefix "The New Yorker" \
  --author "The New Yorker" \
  --tags "new_yorker,magazine,weekly" \
  --source-output source-awesome-english-ebooks-02_new_yorker.json \
  --items-url "https://raw.githubusercontent.com/AHGGG/e-economist-github-source/refs/heads/master/source-awesome-english-ebooks-02_new_yorker.json" \
  --github-owner hehonghui \
  --github-repo awesome-english-ebooks \
  --github-ref master \
  --github-path-prefix 02_new_yorker \
  --discover-input github-discover-sources.json

uv run python scripts/generate_source_json.py \
  --source-id awesome-english-ebooks-04_atlantic \
  --source-title "Awesome English Ebooks - Atlantic" \
  --source-description "Atlantic EPUB index" \
  --item-title-prefix "The Atlantic" \
  --author "The Atlantic" \
  --tags "atlantic,magazine,monthly" \
  --source-output source-awesome-english-ebooks-04_atlantic.json \
  --items-url "https://raw.githubusercontent.com/AHGGG/e-economist-github-source/refs/heads/master/source-awesome-english-ebooks-04_atlantic.json" \
  --github-owner hehonghui \
  --github-repo awesome-english-ebooks \
  --github-ref master \
  --github-path-prefix 04_atlantic \
  --discover-input github-discover-sources.json

uv run python scripts/generate_source_json.py \
  --source-id awesome-english-ebooks-05_wired \
  --source-title "Awesome English Ebooks - Wired" \
  --source-description "Wired EPUB index" \
  --item-title-prefix "WIRED" \
  --author "WIRED" \
  --tags "wired,magazine,tech" \
  --source-output source-awesome-english-ebooks-05_wired.json \
  --items-url "https://raw.githubusercontent.com/AHGGG/e-economist-github-source/refs/heads/master/source-awesome-english-ebooks-05_wired.json" \
  --github-owner hehonghui \
  --github-repo awesome-english-ebooks \
  --github-ref master \
  --github-path-prefix 05_wired \
  --discover-input github-discover-sources.json

# Phase 2: Download EPUBs and extract covers (slow, run separately)
# EPUB files saved to: resources/epub/{source_id}/{item_path}
# Covers embedded as base64 data-URI in JSON (idempotent: skip existing)
uv run python scripts/generate_source_json.py \
  --source-id awesome-english-ebooks-01_economist \
  --source-title "Awesome English Ebooks - Economist" \
  --source-description "Weekly Economist EPUB index" \
  --item-title-prefix "The Economist" \
  --author "The Economist" \
  --tags "economist,weekly" \
  --source-output source-awesome-english-ebooks-01_economist.json \
  --items-url "https://raw.githubusercontent.com/AHGGG/e-economist-github-source/refs/heads/master/source-awesome-english-ebooks-01_economist.json" \
  --resources-dir resources/epub \
  --fetch-covers

# Repeat --fetch-covers for other sources as needed
```

## Outputs

- `source-awesome-english-ebooks-01_economist.json`
- `source-awesome-english-ebooks-02_new_yorker.json`
- `source-awesome-english-ebooks-04_atlantic.json`
- `source-awesome-english-ebooks-05_wired.json`
- `github-discover-sources.json`

## Verification

```bash
uv run python -c "import json; print('economist', len(json.load(open('source-awesome-english-ebooks-01_economist.json', encoding='utf-8'))['items'])); print('newyorker', len(json.load(open('source-awesome-english-ebooks-02_new_yorker.json', encoding='utf-8'))['items']))"
```

Check that:

- item count is non-zero for both files
- item count is non-zero for all generated files
- `github-discover-sources.json` points to `source-awesome-english-ebooks-01_economist.json`
- `github-discover-sources.json` includes New Yorker source entry
- `github-discover-sources.json` includes Atlantic and Wired source entries

## Notes

- Always use raw URLs in `items_url`, not `github.com/.../blob/...`.
- If GitHub API rate-limits, set `GITHUB_TOKEN` and rerun.
- **Two-phase workflow**: Phase 1 generates JSON (fast); Phase 2 downloads EPUBs and extracts covers (slow). Run Phase 2 separately to control timing/batch size.
- **Idempotent**: `--fetch-covers` skips already-downloaded EPUBs and items that already have a base64 cover. Safe to re-run.
- **Resources layout**: `resources/epub/{source_id}/{...item_path}` (e.g., `resources/epub/awesome-english-ebooks-01_economist/01_economist/te_2026.03.07/TheEconomist.2026.03.07.epub`).
- **Cover format**: `data:image/jpeg;base64,{base64}` embedded directly in each item's `cover_url` field. No external image hosting required.
