# PDF Hardening Architecture And Manual Tests

Date: 2026-08-28

## Scope

PDF remains fixed-layout content under `CONTENT_ROOT/library/books`. PDF.js is the
primary Web/Desktop/Mobile-WebView renderer. `/pdf-visual/[itemId]` remains the
secondary native Mobile surface. `SourceItem.checksum` is the active
`document_revision`; this design does not retain revision history.

Deferred work remains unchanged: TOC/page labels, links, search, passwords,
persistent rendered derivatives, another rendering engine, automatic annotation
re-anchoring, export, offline PDF support, and whole-document OCR.

## Before

```mermaid
flowchart LR
    FS[PDF file] --> PATH[Path lookup]
    PATH --> BUNDLE[Bundle/page metadata]
    PATH --> BODY[Whole/range response]
    PATH --> PDFIUM[PDFium render/text]
    PDFIUM --> OCR[OCR by source + page]
    BUNDLE --> WEB[Web PDF.js]
    BUNDLE --> MOBILE[Mobile reader]
    WEB --> ANN[Normalized rectangles]
    WEB --> PROGRESS[Ordinal page progress]

    note1[Size/mtime checks could diverge\nfrom served bytes] -.-> BODY
    note2[Serialized but unbounded wait] -.-> PDFIUM
    note3[OCR, annotations, and progress\nwere not consistently revision-bound] -.-> OCR
    note3 -.-> ANN
    note3 -.-> PROGRESS
```

The old boundaries allowed a path lookup and the eventual stream to observe
different files, admitted unbounded waits around process-wide PDFium work, and
could carry OCR/highlight/progress state across replacement bytes.

## Hardened Architecture

```mermaid
flowchart TB
    FS[CONTENT_ROOT/library/books/*.pdf]
    INDEX[Source refresh/indexer\nSHA-256 + size + mtime + page count]
    DB[(SourceItem + SourceItemUnit\nactive document_revision)]

    FS --> INDEX --> DB

    subgraph API[Authenticated content APIs]
      BUNDLE[/bundle\nrevision-bearing metadata]
      ASSET[/asset document + pages\nexpected revision]
      OCRAPI[/ocr status + scan\nuser + revision + page]
      ANNAPI[/annotations\nuser + revision]
      PROGAPI[/progress\nactive revision]
    end

    DB --> BUNDLE
    DB --> ASSET
    DB --> OCRAPI
    DB --> ANNAPI
    DB --> PROGAPI

    ASSET --> CLOSEDB[Release DB session]
    CLOSEDB --> DESC[Open one source descriptor]
    DESC --> HASH[Copy while validating SHA-256\nindexed stat + size cap]
    HASH --> SNAP[Reference-counted immutable\nverified snapshot]
    SNAP --> RANGE[Bounded 64 KiB range/full stream\nETag + snapshot descriptor pinned]

    SNAP --> ADMIT[Finite PDFium admission\nqueue deadline + Retry-After]
    ADMIT --> LOCK[Process-wide serialized PDFium]
    LOCK --> CAPS[Page/count/pixel/output caps]
    CAPS --> PAGE[Page image/text metadata]

    OCRAPI --> OCRADMIT[Finite manual-scan admission]
    OCRADMIT --> PAGE
    PAGE --> PROVIDER[Configured OCR provider]
    PROVIDER --> OCRDB[(Per-user, per-revision OCR result)]

    BUNDLE --> WEB[Web/Desktop PDF.js]
    BUNDLE --> WEBVIEW[Mobile WebView PDF.js]
    BUNDLE --> NATIVE[Mobile native visual PDF]
    RANGE --> WEB
    RANGE --> WEBVIEW

    WEB --> GEOM[PDF user-space quads\nCropBox origin + rotation + UserUnit\nnormalized fallback]
    WEBVIEW --> GEOM
    GEOM --> ANNAPI
    OCRDB --> WEB
    OCRDB --> WEBVIEW
    OCRDB --> NATIVE
    WEB --> PROGAPI
    WEBVIEW --> PROGAPI
    NATIVE --> PROGAPI

    REPLACE[Revision replacement] --> RESET[Delete old PDF progress\nand hide old derivatives]
    RESET --> DB
```

## Runtime Contracts

- Bundle and asset URLs carry the active SHA-256 `document_revision`.
- Missing expected revision is rejected for PDF OCR, highlight creation/deletion,
  and progress writes. A stale revision returns a structured conflict before
  derivative disclosure or provider work.
- Document delivery opens the source once, copies and hashes it into a bounded
  private snapshot, and streams bounded chunks from a descriptor on those exact
  verified bytes. Positive cache entries retain verified snapshots, never an
  unverified pathname verdict.
- Page render and text extraction consume the same verified snapshot off the
  event loop behind finite PDFium admission and process-wide serialization.
  Page count, dimensions, pixels, extracted characters, and encoded output are
  capped. Busy responses are stable and include `Retry-After`.
- Manual OCR has separate finite admission. The DB session is released before
  file, PDFium, or OCR-provider waits and is reacquired only for persistence.
- OCR identity includes user, source, target, signatures, and revision. After
  provider work, the active source row is locked and revalidated before an atomic
  result upsert; progress and highlight writes use the same short mutation lock.
  PostgreSQL uses `SELECT ... FOR UPDATE`; SQLite first takes a transaction-scoped
  writer reservation with a no-op source-row update, then reloads the row. Source
  replacement participates in the same protocol.
- Source discovery and SHA-256 hashing finish outside a database transaction;
  PDF checksums are never reused from size/mtime alone. Legacy derivative and
  progress backfills require one unambiguous, syntactically valid active SHA-256
  revision; malformed or ambiguous mappings remain hidden.
- Highlights are read, created, and deleted against the active revision. Native
  PDF quad points are primary; normalized rectangles remain the compatibility
  fallback.
- Progress keeps one row per user/source. A different revision replaces the row
  state and resets completion/counting state. Reader and Continue projections
  expose progress only when it matches the active item and unit revision. Source
  refresh removes only rows
  bound to the valid prior PDF revision when the checksum actually changes;
  ambiguous legacy NULL rows remain fail-closed until a current write replaces
  them.
- Mobile WebView authentication recovery is bounded to one refreshed-token retry;
  typed nonfatal OCR/annotation errors do not replace the reader.

## Web/Desktop Manual Checklist

Use at least one normal text PDF and one fixture with a non-zero CropBox origin,
90/180/270-degree page rotation, and non-default UserUnit if available.

### Open, stream, and navigate

- [ ] Open the PDF from Sources and confirm the title/page count are correct.
- [ ] In browser network tools, confirm `document_revision=sha256:...` is present
      on PDF document/page asset requests.
- [ ] Confirm PDF.js range requests return `206`, `Accept-Ranges: bytes`, a valid
      `Content-Range`, ETag, and bounded response body.
- [ ] Move by next/previous, typed page jump, thumbnails, and continuous scroll.
- [ ] Reload and confirm the active-revision page is restored.
- [ ] Switch to another PDF and back; no page, OCR, or highlight from the first
      PDF may appear in the second.

### Highlights and geometry

- [ ] Select single-line and multiline text, create each highlight color, zoom,
      switch reader mode, reload, and confirm geometry remains aligned.
- [ ] Repeat on rotated/CropBox/UserUnit pages and at a non-zero page viewport
      offset; confirm the replayed polygon covers the selected glyphs.
- [ ] Open a saved highlight, copy/lookup it, then delete it and reload to verify
      persistence.
- [ ] Confirm a normalized-rectangle fallback highlight still renders when native
      quad geometry is unavailable.

### OCR and failures

- [ ] On a page without usable text, scan the current page and confirm only that
      page receives an OCR overlay.
- [ ] Tap an OCR word/region and confirm lookup receives the correct page context.
- [ ] Navigate during a slow OCR request; its result must not appear on the new
      page or a different PDF.
- [ ] With OCR disabled, confirm capability text is truthful and no scan request is
      made.
- [ ] Under forced OCR/PDFium saturation, confirm a bounded `429`/`503`, structured
      error code, and `Retry-After`; the reader remains usable.

### Replacement behavior

- [ ] Keep a PDF open, replace it with different bytes under the same filename,
      and refresh the source index.
- [ ] Confirm old asset/OCR/highlight/progress mutations fail with a revision
      conflict and the UI asks for or performs a reload rather than attaching data
      to the replacement.
- [ ] Reopen the replacement and confirm page progress starts from the reset
      policy; old revision highlights/OCR are hidden.
- [ ] Move/rename without changing bytes where the source identity remains the
      same; confirm progress is not reset solely by metadata movement.

## Mobile Manual Checklist

Run both the normal Mobile WebView route and `/pdf-visual/[itemId]` where available.

### WebView reader

- [ ] Open with a valid account and confirm `PDF_READY`, page count, and current
      page messages arrive once for the active source.
- [ ] Expire/remove the access token, reopen, and confirm native supplies one fresh
      token retry. Verify there is no retry loop and raw provider/auth text is not
      bridged.
- [ ] Background/foreground the app, rotate the device, scroll rapidly, and switch
      PDFs; the document and current page must remain tied to the active revision.
- [ ] Create/replay/delete highlights, including a rotated page, then reload.
- [ ] Scan the current page, tap an OCR region, and confirm lookup context and page
      index. Navigate during scanning and verify stale results are ignored.
- [ ] Trigger nonfatal OCR/annotation/progress errors and confirm the reader stays
      visible while a typed error is reported.

### Native visual PDF reader

- [ ] Open a PDF and verify the revision-bearing progress read restores the page.
- [ ] Turn pages, wait for the save debounce, reopen, and verify progress for that
      revision only.
- [ ] Scan a current page whose backend page index differs from its array position;
      confirm the backend index and document revision are sent.
- [ ] Switch between comic and PDF content and confirm comic API call shapes and
      behavior remain unchanged.
- [ ] Replace/reindex the PDF and confirm old progress is not restored and stale
      OCR does not render.

## Local Backend Automation Evidence

A disposable PDF was exercised through the running HTTP backend with the local
account and PostgreSQL. The test copied one real PDF into the library, indexed it,
then atomically replaced the pathname with a different real PDF and removed all
test files and rows afterward. All 32 contract checks passed, including:

- authenticated health, catalog, revision-bearing bundle, text extraction, page
  rendering, HEAD/ETag, and exact `206` range bytes;
- progress, native-quad annotation, selector, stale-revision, and missing-revision
  contracts;
- an in-flight document stream retaining the original verified SHA-256 bytes
  while a new request after pathname replacement failed closed;
- concurrent old-revision progress writes serialized with replacement, followed
  by a reset progress projection and PostgreSQL verification of zero stale
  progress rows;
- old annotations remaining stored but hidden, while old annotation/OCR/asset/
  progress access returned `pdf_revision_changed`;
- the replacement revision serving its own exact range bytes.

The first live pass exposed a same-bytes/recreated-path edge case: source refresh
kept the valid document revision but the already-indexed unit retained the prior
mtime, causing `source_stat_mismatch`. The indexer now reconciles serving stat
metadata for a structurally valid, unchanged-revision PDF unit without rerunning
PDFium; the subsequent live run passed.

Environment limitations observed during this run:

- local OCR truthfully reported unavailable and scan returned `503`, so a real OCR
  provider result was not exercised;
- 24 concurrent page renders all completed before the admission queue saturated,
  so live `pdf_runtime_busy` was not observed (its structured contract remains
  covered by automated tests);
- the pre-existing library index reported two unrelated failures while the
  disposable test item indexed and replaced successfully.

## Release Evidence

Automated migration round trips and fresh/test databases are necessary but are not
the production continuity gate. Before release, rehearse the exact production
revision path through `e2b7c9d4f601` on the latest production backup and record:

- legacy PDF highlight rows successfully bound or intentionally left hidden;
- OCR duplicate-revision rows deterministically reduced on downgrade;
- PDF progress rows backfilled to the active checksum or intentionally left NULL;
- before/after user-visible counts and representative Web/Mobile workflows;
- upgrade, downgrade, and re-upgrade results on that backup.
