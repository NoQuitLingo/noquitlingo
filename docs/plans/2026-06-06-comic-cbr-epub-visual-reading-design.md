# CBR/RAR And EPUB Comic Visual Reading Design

## Goal

Make local Visual Reading accept common comic inputs with minimal user setup:

- `.cbz` / `.zip` remain supported through Python `zipfile`.
- `.cbr` / `.rar` are opened automatically through a controlled archive-tool backend.
- `.epub` files placed under `CONTENT_ROOT/library/comics` are treated as image-page comics and shown in Visual Reading.

The UI should keep using the existing comic contract: `comic:{item_id}:0`, `pages/{index}`, `/api/content/catalog/comic`, `/api/content/bundle`, and `/api/content/asset`.

## Product Acceptance Criteria

- `.cbz` and `.zip` behavior stays unchanged.
- `.cbr` and `.rar` open in Docker/self-hosted runtime without user-side extraction.
- Packaged desktop prefers an existing system 7-Zip install and includes a bundled tool fallback as a release blocker for the out-of-box claim.
- `.epub` files under `CONTENT_ROOT/library/comics` appear in Visual Reading when they contain readable image pages.
- Prose or mixed EPUB files under `library/comics` appear as problem items instead of opening a broken reader.
- One bad file never prevents other comics from appearing.
- The normal user path is a visible library refresh/rescan action, not running `scripts/rebuild_content_index.py` manually.
- Problem cards use stable, actionable copy rather than raw subprocess output.

## Runtime Strategy

RAR support needs an external archive tool because Python's standard library does not decode RAR/RAR5. The app should not depend on users manually extracting files.

Archive tool resolution order:

1. Explicit backend config such as `COMIC_ARCHIVE_TOOL`.
2. System tools on `PATH` and common platform install locations, preferring `7z` / `7zz` / `7za`. Docker-installed tools are covered by this step.
3. Desktop packaged sidecar tool path from a separate config such as `COMIC_ARCHIVE_BUNDLED_TOOL`.
4. If unavailable, mark only that item as unreadable with a clear problem reason.

Local development must support an explicit tool path because a running backend process may not inherit PATH changes until restart.

## Format Handling

### CBZ/ZIP

Keep the current direct ZIP path:

- Validate archive entries.
- Filter supported images.
- Natural-sort image entries.
- Lazily read requested pages.

### CBR/RAR

Add a RAR archive adapter that uses an allowed 7-Zip-style tool, initially `7z`/`7zz`/`7za`.

Indexing should list entries only and build a `ComicManifest`. Asset reads should extract only the requested `pages/{index}` entry using the entry mapping already stored in the manifest. Do not re-list the archive on every page request, and do not extract the whole archive as the normal read path.

The first implementation should support only 7-Zip-style tools. `unrar` and `unar` are deferred unless package/runtime verification proves 7-Zip unavailable in a target environment.

If a `.cbr` file is actually ZIP data, detect that and use the ZIP adapter.

### EPUB Comics

Files ending in `.epub` under `library/comics` should be indexed as Visual Reading candidates, not ordinary Reading books.

The adapter should read the EPUB container, prefer OPF/spine order when available, collect image-page resources, and output the same `ComicManifest` shape as archive comics. The MVP should support narrow image-page EPUBs: spine XHTML `<img>` references and SVG image references when practical. Fallback to image manifest resources is allowed only when the package looks page-dominant, for example fixed-layout/pre-paginated metadata or a minimum image-page count with no substantial prose spine text. It should not try to classify all illustrated EPUBs, and it should not offer Sentence Study capabilities unless a future OCR/text pipeline explicitly supports it.

EPUB files under Reading/library remain Reading books. The `library/comics` location is the user's explicit signal that the EPUB should be treated as Visual Reading material.

## Deployment

### Docker

Install an archive tool in the final runtime image, not only in build stages. The implementation must prove the chosen Debian package in the final image provides `7z`/`7zz`/`7za` and reports `Rar` plus `Rar5` support. Add a build or startup diagnostic that records whether RAR/RAR5 support is available.

### Desktop

Packaged desktop should prefer user/system tools, then fall back to a bundled sidecar tool. Electron should inject the bundled tool path as `COMIC_ARCHIVE_BUNDLED_TOOL`, not `COMIC_ARCHIVE_TOOL`, so user/system tools remain preferred. This keeps users with an existing 7-Zip install fast and preserves out-of-the-box behavior for users without one.

### Local Dev

Use `COMIC_ARCHIVE_TOOL` when set, then PATH lookup. If PATH changes during a session, the current backend/process may need restart to see it.

## Security And Reliability

- Never pass commands through shell strings; use argument arrays.
- Use bounded subprocess streaming for page extraction. Do not use `capture_output=True` for potentially large page bytes.
- Set `stdin` to `DEVNULL`, kill the process on timeout or byte-limit overflow, and cap list output size.
- Normalize and reject unsafe archive paths, including absolute paths, drive-letter paths, backslashes, and traversal.
- Reject archive entry names with control characters.
- Expose only opaque `pages/{index}` paths to clients.
- Limit maximum page count, single-page size, and extracted byte size.
- Add command timeouts and bounded concurrency for archive operations.
- Treat encrypted/password archives as unreadable with a user-facing problem reason.
- Keep failed/unreadable items in the index as problem previews rather than failing the whole scan.
- Bump the content cache version after index changes so `source-summary` updates promptly.

Problem metadata should use stable fields such as `diagnostic_code`, `problem_label`, `problem_detail`, and `recommended_action`. Raw tool stderr belongs in diagnostics/logs, not primary card copy.

## User-Facing States

- Empty library: explain accepted formats and the `library/comics` location.
- Scanning: show that local comics are being scanned when Refresh calls `POST /api/content/index/refresh?scope=visual-reading&wait=true` or the equivalent API client helper.
- Problem files: show unreadable comics alongside readable ones or in a visible problem section.
- Tool unavailable: explain that CBR/RAR support is unavailable in this runtime and name the expected archive backend.
- Encrypted/corrupt/oversized/no-images: show specific reason and safe next action.
- Page extraction failure: reader should show the page number and reason with Retry and Back to Library actions.

## Testing

- Unit-test tool resolution with fake binaries and explicit path configuration.
- Unit-test RAR adapter command construction without invoking shell.
- Use generated ZIP/EPUB fixtures for deterministic tests.
- Gate real RAR integration tests behind tool availability.
- Verify source summary/catalog include `.epub` comics and readable `.cbr/.rar` items.
- Verify unreadable RAR items do not block `.cbz`/`.epub` indexing.

## Non-Goals

- Do not add `patool` as a core dependency.
- Do not support arbitrary archive formats beyond the comic set in this phase.
- Do not implement OCR, translation, or Sentence Study for image comics in this phase.
- Do not require users to manually extract `.cbr/.rar` files.
