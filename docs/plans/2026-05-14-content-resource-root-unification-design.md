# Content Resource Root Unification Design

## Context

LumoraLingo now has several content resource surfaces: remote reading downloads, local book imports, comics, audiobooks, podcast offline audio, MOBI/AZW3 conversion output, and provider-specific catalog roots. These are currently controlled by many environment variables, including `CONTENT_DOWNLOAD_DIR`, `EPUB_LIBRARY_DIR`, `COMIC_LIBRARY_DIR`, `LOCAL_RESOURCES_DIR`, `LOCAL_EPUB_LIBRARY_DIR`, `LOCAL_COMIC_LIBRARY_DIR`, `LOCAL_AUDIOBOOK_LIBRARY_DIR`, and `LOCAL_CONVERTED_EPUB_DIR`.

The product has not been released yet, so we can make a clean breaking change and avoid preserving legacy path environment variables.

## Goals

- Expose one user-facing content root instead of many format-specific path variables.
- Give every content type a clear, predictable location under that root.
- Keep user-owned local libraries separate from app-managed downloads and derived caches.
- Make provider code depend on one internal path registry, not direct environment variables.
- Simplify desktop and Docker deployment configuration.
- Keep future extension points for additional local resource types without adding more env vars.

## Non-Goals

- Backward compatibility for old path environment variables.
- Cloud/object-storage abstraction in this phase.
- Changing API contracts for content bundle/catalog/player endpoints.
- Moving dictionary runtime ownership into this content resource root; dictionary resources remain governed by dictionary runtime contracts.

## Recommendation

Use one public content root:

```env
CONTENT_ROOT=/path/to/lumoralingo-content
```

Keep only true operational settings separate:

```env
EBOOK_CONVERT_BINARY=
EBOOK_CONVERT_TIMEOUT_SECONDS=300
```

All content paths derive from `CONTENT_ROOT` through one backend path registry.

## Canonical Layout

```text
CONTENT_ROOT/
├── library/
│   ├── books/          # user/local books: EPUB, MOBI, AZW3, PDF, Calibre folders
│   ├── comics/         # user/local ZIP/CBZ comics
│   └── audiobooks/     # user/local audiobook folders/files
├── downloads/
│   ├── reading/        # remote/subscribed reading EPUB downloads
│   └── podcasts/       # podcast audio/offline cache
├── cache/
│   ├── converted-epub/ # MOBI/AZW/AZW3 -> EPUB output
│   ├── covers/         # future derived cover cache
│   └── manifests/      # future derived provider manifests
└── staging/
    └── transcription/  # temporary transcription upload/staging files
```

The ownership model is:

- `library/`: user-owned imported/local media. The app may scan and read it, but must not mutate source files.
- `downloads/`: app-managed durable remote/offline content.
- `cache/`: app-managed rebuildable derived artifacts.
- `staging/`: app-managed temporary workflow files.

## Backend Path Registry

Add one module, likely `app/services/content/resource_paths.py`, that exposes a typed resolver:

```python
content_paths.root
content_paths.local_books
content_paths.local_comics
content_paths.local_audiobooks
content_paths.downloaded_reading
content_paths.downloaded_podcasts
content_paths.converted_epub_cache
content_paths.transcription_staging
```

All paths are created lazily or during resolver construction. Providers and services should import this registry rather than reading settings directly for content paths.

## Settings Contract

Replace the current content path settings with:

```python
CONTENT_ROOT: str = ""
EBOOK_CONVERT_BINARY: str = ""
EBOOK_CONVERT_TIMEOUT_SECONDS: int = 300
```

Default root should remain deterministic and local-dev friendly. A simple default is:

```text
<USER_HOME>/content
```

`USER_HOME` remains separate because it is broader app state, not just content resources.

Remove these content path settings from public configuration and code:

```text
CONTENT_DOWNLOAD_DIR
EPUB_LIBRARY_DIR
COMIC_LIBRARY_DIR
LOCAL_RESOURCES_DIR
LOCAL_EPUB_LIBRARY_DIR
LOCAL_COMIC_LIBRARY_DIR
LOCAL_AUDIOBOOK_LIBRARY_DIR
LOCAL_CONVERTED_EPUB_DIR
```

## Provider Mapping

- `EpubProvider` scans downloaded reading from `content_paths.downloaded_reading` and converted EPUB cache from `content_paths.converted_epub_cache`.
- The local book scanner scans `content_paths.local_books`.
- Comic provider scans `content_paths.local_comics`.
- Audiobook provider scans `content_paths.local_audiobooks`.
- Podcast download/offline logic writes under `content_paths.downloaded_podcasts`.
- Transcription staging uses `content_paths.transcription_staging` unless a later transcription-specific deployment design requires a remote/public staging root.

## Desktop Contract

Desktop should inject only one managed backend path:

```ts
env.CONTENT_ROOT = selectedContentRoot;
```

Electron should stop deriving and passing format-specific env vars. The backend owns the layout.

## Deployment Contract

Docker/deploy examples should expose one content path:

```env
CONTENT_ROOT=/var/lib/lumoralingo/content
```

The deployment volume should continue to persist `/var/lib/lumoralingo`, but content layout under it should be backend-owned.

## Error Handling

- If `CONTENT_ROOT` cannot be created, startup should fail with a clear path/permission error.
- If a derived local library folder is missing, the resolver should create it.
- If a user places unsupported files under `library/books`, scanners should keep them catalog-visible only when there is an explicit unsupported-resource behavior, otherwise ignore them.
- Conversion errors remain item-level errors and should not make the whole resource root unhealthy.

## Testing Strategy

- Unit test `Settings.content_root` default and override behavior.
- Unit test the path registry derives the canonical layout and creates directories.
- Update provider tests to assert each provider reads from `content_paths`, not legacy env fields.
- Update desktop managed-env tests to assert only `CONTENT_ROOT` is injected.
- Update deploy example tests or static checks if present.
- Run focused backend content tests and desktop managed-env tests.

## Migration Notes

Because the product has not been released, no runtime migration is required. Existing local development folders can be manually moved or reselected. Documentation should present the new root as the only supported model.
