# Unified Local Book Library And MOBI Support Design

## Context

Desktop currently maps one configured content directory into format-specific roots:

- `CONTENT_DOWNLOAD_DIR=<configured root>`
- `LOCAL_EPUB_LIBRARY_DIR=<configured root>/epub`
- `LOCAL_COMIC_LIBRARY_DIR=<configured root>/comics`
- `LOCAL_AUDIOBOOK_LIBRARY_DIR=<configured root>/audiobooks`

This makes local import inconvenient for users because a copied Calibre book folder can land outside the only scanned EPUB root. The concrete failing case is a Calibre book folder copied to `C:\content\nce-content-download-local\mobi\Don Norman\The Design of Everyday Things_ Revis (84)`. That folder contains a MOBI file and `metadata.opf`, but no EPUB, so it is invisible to the current Reading source scanner.

Calibre uses a book-centered library layout: author folders contain book folders, and each book folder contains one or more formats, `metadata.opf`, and often `cover.jpg`. LumoraLingo should recognize that shape instead of requiring users to manually sort files into format-specific folders.

## Goals

- Let users point LumoraLingo at one local library root.
- Recognize Calibre-style book folders by `metadata.opf` plus nearby book files.
- Show one catalog item per book folder, not one item per format directory.
- Support MOBI/AZW3 reading by converting to EPUB and reusing the existing EPUB reading pipeline.
- Keep original user files untouched.
- Keep Reading and Sentence Study behavior on the existing EPUB/content bundle path.

## Non-Goals

- Native MOBI/AZW3 parsing in the backend.
- PDF sentence-level reading or OCR in this phase.
- Modifying Calibre's own library database.
- DRM removal or handling DRM-protected files.
- Replacing the existing EPUB provider.

## Recommended Approach

Add a local book scanner that treats the local resource root as a unified library root. The scanner should detect Calibre-style folders and produce normalized local book records with available formats, metadata, cover, and support status.

For reading:

1. If a book folder contains EPUB, use it directly.
2. If it contains MOBI/AZW3 but no EPUB, convert it to EPUB with Calibre `ebook-convert`.
3. Store converted EPUBs in an app-managed cache under LumoraLingo storage.
4. Register/open the converted EPUB through the existing EPUB provider.
5. If conversion is unavailable or fails, keep the book visible with a clear unavailable/conversion-failed status.

This follows Talebook's practical converter-based pattern and avoids introducing a parallel native MOBI content protocol.

## Local Library Model

The scanner should support two shapes:

1. Calibre-style book folders:
   - `.../<author>/<book title> (<calibre id>)/metadata.opf`
   - sibling files such as `.epub`, `.mobi`, `.azw3`, `.pdf`, `cover.jpg`
2. Simple user folders:
   - any subfolder containing supported book files, with or without `metadata.opf`

Ignore hidden/system folders and Calibre trash folders such as `.caltrash`.

The normalized record should include:

- Stable local book id based on canonical path or source file hash.
- Display title and author from `metadata.opf` when available.
- Cover from `cover.jpg` when available.
- Available formats with absolute source paths kept server-side only.
- Preferred readable source: EPUB first, then convertible MOBI/AZW3.
- Status: `ready`, `needs_conversion`, `converting`, `conversion_failed`, or `unsupported`.

## Conversion Pipeline

Conversion should be optional and deterministic.

- Converter: Calibre `ebook-convert` executable.
- Configuration: optional converter path env setting, otherwise discover from `PATH`.
- Cache key: source file hash plus converter/options version.
- Output: internal EPUB path under app-managed cache/download storage.
- Timeout: bounded conversion timeout with captured logs.
- Failure handling: store/report failure reason without hiding the original book.

Do not write converted EPUBs into the user's Calibre/library folder.

## Integration Points

- Desktop env should stop forcing built-in local sources to only `<root>/epub`, `<root>/comics`, and `<root>/audiobooks` for reading discovery. It should expose the unified local resource root to the backend.
- Reading source refresh should call the local book scanner for built-in local reading items.
- Existing EPUB access behavior should continue to treat local items as accessible without a download record.
- Converted EPUBs should be resolvable by `EpubProvider` without leaking absolute paths to the client.
- UI should show conversion-needed/failure states instead of silently omitting MOBI-only books.

## Alternatives Considered

### Native MOBI Provider

Directly parse MOBI/AZW3 into LumoraLingo content bundles. This avoids an external converter, but MOBI/KF8 parsing is complex, chapter/asset extraction is format-specific, and it would duplicate much of the EPUB pipeline.

### Frontend Foliate-Based Reading

Use a frontend reader such as Foliate to open MOBI/AZW3 blobs directly. This is useful for plain viewing, but it does not naturally feed LumoraLingo's backend sentence extraction, study highlights, progress cursors, and Sentence Study pipeline.

### Catalog-Only Recognition

Show MOBI/PDF/AZW3 as unsupported local books. This is useful as an interim UX improvement but does not solve MOBI reading.

## Risks

- `ebook-convert` is a heavyweight external dependency and may not be installed.
- Conversion can be slow or fail on malformed or DRM-protected files.
- Converted EPUB output quality varies by source file.
- Large recursive scans can be expensive without caching and ignored-folder rules.
- Stable ids must not change when a converted cache is regenerated.

## Testing Strategy

- Unit test local scanner against Calibre-style folders with `metadata.opf`, `cover.jpg`, and multiple formats.
- Unit test MOBI-only folder appears as `needs_conversion` instead of being omitted.
- Unit test EPUB-preferred behavior when both EPUB and MOBI exist.
- Unit test converter command construction, missing converter, timeout, and failed conversion.
- Integration test built-in local reading shelf includes a MOBI-only Calibre folder after conversion support is wired.
- Regression test local EPUB access still bypasses download-record requirement.
