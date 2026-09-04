---
name: PDF Runtime
description: Current contracts for indexed PDF identity, PDF.js worker loading, verified flat page-tree optimization, page assets, thumbnails, and reader verification.
---

# PDF Runtime

Use this playbook before changing PDF indexing, bundles/assets, PDF.js, Web/Desktop
PDF UI, or the Mobile PDF WebView.

## Ownership Map

| Concern                                            | Owner                                                    |
| -------------------------------------------------- | -------------------------------------------------------- |
| PDF metadata, page rendering, and bundle page refs | `app/services/content_providers/pdf/provider.py`         |
| Exact source snapshot/revision validation          | `app/services/content_providers/pdf/source_identity.py`  |
| Flat page-tree attestation                         | `app/services/content_providers/pdf/page_tree_policy.py` |
| Serialized/bounded PDFium work                     | `app/services/content_providers/pdf/runtime.py`          |
| Authenticated bundle and asset HTTP boundary       | `app/api/routers/content_interfaces/content_bundle.py`   |
| PDF.js worker and document options                 | `apps/web/src/views/pdf/pdfDocumentLoader.ts`            |
| PDF.js compatibility worker entry                  | `apps/web/src/views/pdf/pdfWorkerCompat.mjs`             |
| Lumora PDF.js patch                                | `patches/pdfjs-dist@*.patch`                             |
| Worker/patch release contract                      | `apps/web/scripts/check-pdf-worker-bundle.mjs`           |
| Desktop/Web reader                                 | `apps/web/src/views/pdf/PdfReaderView.tsx`               |
| Mobile WebView reader                              | `apps/web/src/views/pdf/MobilePdfReaderView.tsx`         |

## Reader Boundaries

The two reader entries share content contracts but not the same UI or request
shape:

```text
Web / Electron
  /pdf/:itemId
    └─ desktop reader, including a bounded page-thumbnail sidebar

Mobile native app
  native PDF screen
    └─ dedicated WebView at /mobile-pdf/:itemId
         └─ PDF.js pages; no desktop thumbnail sidebar
```

Do not infer Mobile behavior from `/pdf`, or Desktop behavior from `/mobile-pdf`.
A benchmark must use the supported entry and verify the native action, WebView
target when applicable, and final route.

## Exact Document Identity

PDF optimization and derived assets are valid only for the indexed bytes they
describe:

- `document_revision` is the immutable SHA-256 asset identity exposed to clients.
- Bundle and asset requests resolve the accessible indexed PDF first and require
  the requested revision to match the current indexed resource.
- Backend file work uses a verified snapshot so source replacement cannot mix old
  metadata with new bytes.
- The bundle's `page_count`, `pdf_load_policy`, page refs, and asset revision must
  come from the same source identity.
- Backend origin, account scope, source ID, and revision must agree; never combine
  metadata from one backend with asset bytes from another.

`GET /api/content/asset?...&path=document` is the authenticated PDF byte source
and supports Range requests. The PDF.js worker is not loaded from this endpoint;
it is part of the Web application bundle.

## PDF.js Worker Contract

The worker must be emitted as a local Vite asset and referenced by a resolvable
relative bundle URL:

```text
pdfDocumentLoader.ts
  └─ pdfWorkerCompat.mjs?worker&url
       └─ bundled pdf.worker asset
```

Do not leave the browser to resolve the bare runtime specifier
`pdfjs-dist/build/pdf.worker.mjs`, and do not add a CDN worker fallback. Such a
specifier can pass development resolution but fail in an Android WebView or
packaged build as `Setting up fake worker failed`.

`pnpm --filter @lumoralingo/web build` runs
`apps/web/scripts/check-pdf-worker-bundle.mjs`. The gate verifies that:

- the compatibility worker imports a bundled relative worker asset;
- no emitted module retains the unresolved bare worker specifier;
- the installed PDF.js worker still contains the Lumora flat-page-tree patch;
- a synthetic verified flat tree loads a middle page within the bounded Range
  request contract and stale attestation falls back safely.

A `pdfjs-dist` upgrade is not complete until the repository patch applies to the
new version and this build gate passes. Upgrading the package alone can silently
remove the custom fast path or break worker emission.

## Verified Flat Page-Tree Fast Path

PDF.js stock traversal intentionally tolerates malformed or hierarchical page
trees. A large one-level `/Pages` tree can therefore fan out across many page
objects. Lumora uses a narrow opt-in optimization:

```text
index exact PDF snapshot
  └─ strict backend attestation
       └─ persist pdf_load_policy = verified_flat_direct
            └─ bundle exact revision + policy
                 └─ PDF.js directly selects root Kids[pageIndex]
                      ├─ selected page passes runtime checks → use it
                      └─ mismatch → reject fast path and use stock traversal
```

The backend emits `verified_flat_direct` only when all of these are true:

- the document is readable, strict-parseable, and not encrypted;
- catalog `/Pages` is an indirect `/Pages` dictionary;
- `/Count` equals the indexed positive page count;
- root `/Kids` length equals that count;
- every child is a unique indirect direct `/Page` without `/Kids`;
- every child's `/Parent` is the verified root `/Pages` object.

Any unsupported, ambiguous, stale, or malformed structure fails closed by
omitting the policy. A client enables the fast path only when it has both a valid
SHA-256 `document_revision` and a matching versioned policy. The patched worker
rechecks root count/Kids and the selected page's type and parent before caching
it; a mismatch permanently rejects the fast path for that document instance and
continues through stock PDF.js traversal.

Keep these options semantically separate:

```text
disableAutoFetch / disableStream
  = network fetching policy

verified_flat_direct
  = backend-attested document structure
```

Do not use `disableAutoFetch` as evidence that a page tree is trustworthy. The
16 KiB Range chunk is currently limited to Mobile WebView plus a verified flat
tree. Other PDFs keep the normal PDF.js chunk policy. Re-benchmark chunk size if
the direct-lookup behavior or visible-page workload changes.

## Page And Thumbnail Asset Contract

| Asset path                   | Purpose                                          | Current representation                            |
| ---------------------------- | ------------------------------------------------ | ------------------------------------------------- |
| `document`                   | PDF.js document loading                          | Original PDF bytes with Range support             |
| `pages/{index}`              | Full page image for reading/OCR-compatible flows | High-resolution PNG                               |
| `page-thumbnails/v1/{index}` | Web/Desktop navigation thumbnail                 | Aspect-preserving WebP within 192×256, quality 78 |

The bundle exposes full and thumbnail paths separately under
`metadata.page_refs[*]`. Clients should prefer `thumbnail_asset_path` for compact
navigation UI and may fall back to `asset_path` only for compatibility with an
older backend. Never use `pages/{index}` as the steady-state thumbnail source;
mounting several full page PNGs can multiply route bandwidth even when first
paint is locally fast.

`192×256` is a maximum box, not a forced aspect ratio. Do not stretch pages to
that exact size. The `v1` path is part of cache identity: changing dimensions,
format, encoder behavior, or visual semantics requires a new versioned path so
immutable old derivatives cannot survive under the same URL.

Page assets requested with the exact `document_revision` may use long-lived
private immutable browser caching. A request without the exact revision remains
revalidating/non-immutable. Keep derivative URLs revision-addressed and preserve
the source revision as their ETag identity.

Thumbnail rendering is currently on-demand, serialized through the bounded
PDFium runtime, and constrained by pixel/output limits. Browser immutable caching
handles repeat visits on the same client. Add import-time generation or a
persistent server cache only after production CPU, queue wait, and cross-user
cold-hit data demonstrate that on-demand rendering is a bottleneck; do not add a
second cache by assumption.

## Performance Guardrails

- Mount current/visible pages and a bounded navigation window rather than every
  page in a long document.
- Treat first usable page latency and post-ready request/byte fan-out as separate
  budgets.
- Measure first-, middle-, restored-, and last-page access; a first-page-only test
  does not exercise page-tree lookup.
- Test cold and warm browser/cache profiles on the real Desktop and Mobile entry
  paths. Development-client timing is diagnostic, not a Preview/Release claim.
- Use [Application Performance Benchmarking](application-performance-benchmarking.md)
  for readiness, cache, sampling, and reporting semantics.

## Change Checklist

When changing PDF.js, loading policy, or assets:

1. Preserve stock PDF.js behavior for unverified documents and test malformed or
   stale policy fallback.
2. Preserve exact revision checks across bundle, document Range, page images, and
   thumbnails.
3. Run provider/router tests for media type, dimensions, output bounds, and cache
   headers.
4. Run Web and Mobile PDF behavior tests, including cancellation and route/source
   replacement.
5. Run the Web production build so the worker and patch contract executes.
6. Benchmark real user entries with request counts/bytes before and after first
   rendered Canvas, including a middle-page restore.
7. Rebuild the APK only when Mobile/native/config dependencies changed; a backend
   or Desktop-only thumbnail change does not by itself require a new APK.
