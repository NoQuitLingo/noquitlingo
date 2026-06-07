# Content OCR Overlay Design

## Goal

Add OCR-assisted text extraction and overlays as a general Content capability for image-backed reading surfaces on Web and Mobile.

Users should be able to scan supported visual content targets for text, render recognized text over the original image positions when geometry is trustworthy, tap or click recognized text to query contextual meaning through the Reading dictionary/explanation flow, and hide or show OCR overlays quickly. Phase 2 should support an explicit whole-item OCR scan for supported content.

First implementation must be gated by a model-output spike. The preferred first spike is PaddleOCR/PP-OCR because it is Apache-2.0, line/word-oriented, and more directly aligned with clickable OCR overlays than document-parser output. PaddleOCR-VL remains a parallel comparison candidate, but it should not be the only first route because it may not provide stable word-level geometry on visual reading pages. Until the spike proves otherwise, the product contract is region/line overlays with a token chooser: users tap an OCR region/line, choose a token from recognized text, and only then run dictionary lookup/logging. Direct word taps are enabled only for OCR results with provider-backed word geometry.

## Protocol Revision

This feature intentionally revises OCR from a Comic-only feature into an additive capability of the unified Content protocol.

Current `docs/playbooks/comic-content-protocol.md` excludes text learning overlays and OCR behavior from the frozen image-only Comic protocol. `docs/playbooks/content-protocol-epub.md` already allows EPUB units with `content_profile=image_pages|fixed_layout|mixed`. Implementing this feature requires protocol updates that introduce optional OCR capability metadata while preserving existing content-provider boundaries:

- Comic archives remain ZIP/CBZ only.
- Clients still address page assets only through opaque `pages/{index}` paths.
- Clients never receive archive entry names, filesystem paths, or provider-local paths.
- EPUB assets still resolve by normalized manifest href through existing content asset APIs; clients must not receive raw EPUB container paths.
- Future PDF OCR should fit the same `source_id + target` contract, but PDF provider/rasterization is out of first-version scope.
- OCR is optional capability metadata, not a replacement for image-page rendering, EPUB prose extraction, or progress persistence.
- OCR capability should be advertised additively through content metadata, for example `metadata.capabilities.ocr`, while preserving current capabilities unless OCR is enabled.
- Comic progress remains page-based and unchanged.
- EPUB progress remains sentence/page/region-based according to existing unit metadata and is not replaced by OCR state.

The implementation plan must include updates to the Comic and EPUB/content protocol playbooks before product code ships.

## Context

- Stable comic source id remains `comic:{item_id}:0`; Web and Mobile should use their existing `getComicSourceId(itemId)` helpers rather than string interpolation for Comic targets.
- EPUB image-heavy and fixed-layout units are valid Reading surfaces and already expose `content_profile=image_pages|fixed_layout|mixed` plus content capabilities metadata.
- First implementation surfaces:
  - Web: `apps/web/src/views/comic/ComicReaderView.tsx`
  - Mobile: `apps/mobile/src/features/visual-reading/ComicReaderScreen.tsx`
- Later first-class EPUB surfaces should reuse the same Content OCR API and image-overlay presentation where EPUB pages or blocks are image-backed.
- Existing lookup flows:
  - Web uses `packages/shared/src/hooks/useWordExplainer.ts` plus `apps/web/src/components/reading/WordInspector.tsx`.
  - Mobile uses `apps/mobile/src/hooks/useWordExplainer.ts` plus `apps/mobile/src/components/DictionaryModal.tsx`.
- Reading lookup behavior is based on selected text plus sentence context. Content OCR should pass the actual source metadata, for example `sourceType: "comic"`, `sourceId: getComicSourceId(itemId)`, and an OCR line or region as `context_sentence`.
- `VocabLearningLog` and unfamiliar-item aggregation can include OCR lookups through normal `source_type` / `source_id` provenance, but source-title labeling for visual-only targets should be added or accepted as raw source ids until implemented.
- Future user-triggered screenshot OCR should be modeled as a separate client-capture input type with optional `source_context`; it must not be forced through content asset resolvers or shared content cache.

## Open Source Research Takeaways

Parallel subagent research inspected PaddleOCR/PP-OCR, PaddleOCR-VL, manga-image-translator, ComicTextDetector, BallonsTranslator, and general OCR formats/projects such as hOCR, ALTO, PAGE XML/OCR-D, Tesseract, EasyOCR, docTR, MMOCR, Kraken, OCRmyPDF, and PDF.js text layers.

Actionable findings:

- Mature OCR systems usually model a hierarchy like page -> region/block -> line -> word, but comic-specific public APIs often expose reliable region/line blocks and weak or absent word geometry.
- PP-OCR exposes detector polygons (`dt_polys`), detector scores, recognized texts, recognition scores, recognized polygons, and axis-aligned boxes; `return_word_box` exists, but word boxes are recognition-column derived from line boxes, not independently detected word polygons.
- PaddleOCR-VL is useful for document parsing comparison; its public outputs emphasize layout blocks, block content, reading order, JSON, and markdown. Markdown is not overlay geometry, and direct word taps should not be inferred from VL output.
- Manga-specific projects reinforce that text detection, OCR recognition, line grouping, reading order, and rendering are separate stages. Recognition text and confidence should stay attached to the exact line/region geometry that produced the crop.
- Long-strip/webtoon pages may require tiling or rearrangement. Any tiling, rotation, upscaling, unwarping, orientation correction, or deskewing must be back-projected to original image pixels or marked non-interactive.
- hOCR, ALTO, PAGE XML, EasyOCR, MMOCR, and PaddleOCR use different coordinate and confidence conventions. LumoraLingo must normalize into an app-owned schema with explicit coordinate units, origin, confidence scale, and geometry provenance.
- PDF.js/OCRmyPDF-style overlays confirm the right UI architecture: keep the original image unchanged, render a separate positioned OCR layer, recompute on viewport changes, cap overlay nodes, and avoid making every tiny OCR target noisy for screen readers.
- GPL projects (`manga-image-translator`, `ComicTextDetector`, `BallonsTranslator`) are useful as private quality ceilings and UX references only. Do not copy their schemas, code, model wrappers, project files, Docker images, or model weights into LumoraLingo.

## PaddleOCR / PaddleOCR-VL Direction

The first production-oriented candidate is a PaddleOCR/PP-OCR worker. PaddleOCR-VL should be evaluated in parallel as a document-parser/VLM comparison, using Hugging Face as the model-card/distribution reference, not as a hosted inference target.

Important constraints for PaddleOCR/PP-OCR:

- It is Apache-2.0 and therefore the safest candidate for direct production work after normal dependency/model review.
- It is a conventional OCR pipeline with text detection and recognition, which better matches clickable line/word overlays than a block-level document parser.
- PP-OCR can expose line geometry and may expose word/character geometry through options such as `return_word_box`; these word boxes are derived from recognition spans inside detected line boxes, so direct word taps still require visual alignment validation and conservative geometry labeling.
- Coordinate-space validation remains mandatory. Orientation classification, unwarping, deskewing, or other preprocessing may affect whether returned boxes map to original image pixels.

Important constraints for PaddleOCR-VL from the model page:

- It is an Apache-2.0 multilingual document parsing/OCR model.
- It is not currently deployed by Hugging Face Inference Providers.
- Official usage is through PaddleOCR, for example `PaddleOCRVL(pipeline_version="v1")`, with JSON/markdown outputs.
- The documented vLLM flow accelerates the VLM recognition backend; it is not by itself a complete OCR service with layout, reading order, and page-coordinate geometry.
- The default output may be layout blocks, generated text, or markdown rather than stable line/word geometry. It should not enable direct word taps unless the spike proves provider-backed word coordinates align with the original image.

The app should call a custom OCR worker that runs the full PaddleOCR/PP-OCR or PaddleOCR-VL pipeline. If vLLM is used, it is an internal acceleration backend behind that worker.

## Required Spike Before Implementation

Before building product overlay code, run a focused OCR feasibility spike. Do not treat PaddleOCR-VL as the only first route.

Use 5-10 representative visual content targets, weighted toward Comic pages for the first implementation:

- clean English speech bubbles
- stylized lettering
- small captions or signs
- dark/noisy backgrounds
- long-strip/mobile comic layout
- rotated/skewed page
- EPUB fixed-layout or image-page sample if available
- EPUB mixed content image block if in scope
- image-like PDF page sample as a future compatibility reference only, not a v1 implementation target
- non-English or mixed-language page if in scope

Run this minimum candidate set on the same pages:

- PaddleOCR/PP-OCR baseline with OCR-only config and word-box output enabled when available.
- PaddleOCR-VL comparison to verify whether it returns usable original-image geometry beyond markdown or block output.
- Optional private/external manga-specific benchmark such as manga-image-translator or ComicTextDetector + PaddleOCR, used only to understand quality ceilings and not as a direct LumoraLingo dependency.

Capture for each page and candidate:

- `save_to_json` output
- markdown output
- printed/raw output if useful
- model and pipeline versions
- full OCR config
- image dimensions
- normalized `content-ocr-v1` output
- visual overlay artifact drawn on the original image with region/line polygons, bboxes, word boxes when present, reading-order labels, and confidence labels
- cold and warm latency
- CPU/GPU hardware and memory use
- preprocessing, tiling, rotation, upscaling, orientation, unwarping, deskewing, and coordinate back-projection flags

Answer these questions before enabling direct word taps:

- Does the output contain text regions, lines, words, or only generated text/markdown?
- Are coordinates rects, quads, polygons, or absent?
- Are coordinates in original image pixel space after orientation/unwarping/preprocessing?
- Is reading order stable enough for line/region context?
- Is word geometry stable enough to tap directly without polluting vocabulary logs?
- Are confidence values detection confidence, recognition confidence, or a provider-specific aggregate?
- Are text hierarchy levels internally consistent, for example region text equals ordered line text and line text equals ordered word text when words exist?

If word geometry is absent or unreliable but line/region recognition is usable, the first shippable UX remains valid through the token chooser. The spike only decides whether direct word taps can replace the chooser for high-quality provider-backed word geometry.

Build a throwaway visual overlay outside product code that draws raw returned boxes on the original image. Product implementation should not proceed past fake-provider UI wiring until this visual alignment is acceptable.

Compare PaddleOCR-VL against at least one line/word-oriented baseline such as PP-OCR. PaddleOCR-VL may be better at document parsing, but a conventional OCR detector/recognizer may provide better clickable word geometry.

## Build -> Eval Loop

Content OCR should be built through small, repeatable Build -> Eval loops. The goal is to increase automation over time without pretending that OCR quality and overlay usability can be fully evaluated by tests on day one.

Principles:

- The design document is the source of truth. Every continuation must read this document before changing implementation scope.
- Each loop defines a build target, automated evals, human-in-the-loop evals when needed, and a decision gate.
- Human feedback is a first-class file artifact under `docs/evals/content-ocr/` and must be referenced from this plan or the later implementation plan.
- Do not record process chatter in this design document. Record stable decisions, evaluation criteria, artifact locations, and links to feedback files.
- As the workflow matures, reduce human review and promote checks into automated evals. If results are unstable, ambiguous, or user-facing quality cannot be inferred from metrics, increase human review.
- Stable lessons, validation workflows, or reusable pitfalls discovered during Build -> Eval must be promoted into unified project memory: `AGENTS.md` for repo-wide agent memory, a playbook for durable workflow details, or a skill if the workflow becomes reusable across projects. If ownership is unclear, ask the user before writing memory.

### Loop 1: OCR Model Spike Eval

Build target:

- Prepare 5-10 representative visual content targets, weighted toward Comic pages.
- Run PP-OCR baseline and PaddleOCR-VL comparison on the same inputs.
- Generate raw provider output, normalized `content-ocr-v1`, and visual overlay artifacts over the original image.

Automated eval:

- Validate normalized schema.
- Validate image dimensions, coordinate origin/unit, bbox clipping, non-positive box drops, confidence normalization, and hierarchy consistency.
- Flag missing geometry, preprocessed coordinate space, high invalid-box counts, excessive text length, and response truncation.

Human-in-the-loop eval:

- User reviews overlay artifacts for text readability, region/line grouping, reading order, and visual coordinate alignment.
- Use Practical v1 acceptance: clean/important text should produce readable line/region results; coordinates should be visually aligned on the original image; hard pages may fail if the artifact explains why; direct word taps are not required.
- Record feedback in `docs/evals/content-ocr/YYYY-MM-DD-model-spike.md` using the eval template.

Decision gate:

- Proceed to fake-provider UI loop if PP-OCR line/region output is good enough for region/line token chooser on representative clean pages.
- Continue model spike or change provider if clean pages cannot produce usable region/line text or coordinate alignment is not trustworthy.

### Loop 2: Web Interaction Eval

Build target:

- Use fake normalized OCR results in the Web Comic reader.
- Cover current-target state, overlay rendering, token chooser, OCR text correction for a single lookup, and WordInspector lookup metadata.
- Do not connect real OCR worker, Mobile, EPUB, PDF, screenshot OCR, or whole-item batch in this loop.

Automated eval:

- Web behavior tests for overlay z-order over navigation zones, shortcut guards, `Escape` priority, token chooser open/close, no logging before token selection, direct word tap gating, and source metadata passed to lookup.
- Unit tests for rendered coordinate mapping and untrusted-geometry fallback.

Human-in-the-loop eval:

- User completes the v1 journey on Web: discover OCR, scan current page with fake data, view overlay, tap a region, choose a token or phrase, optionally edit OCR text for this lookup, open WordInspector, close overlay.
- User records whether controls are understandable, whether overlay is readable, whether token chooser flow is acceptable, and whether any state/copy is confusing.
- Record feedback in `docs/evals/content-ocr/YYYY-MM-DD-web-interaction.md` using the eval template.

Decision gate:

- Proceed to implementation planning for real current-target scan only when automated Web tests pass and human feedback does not reveal a blocking journey issue.
- If feedback identifies confusion or repeated manual corrections, revise the interaction or model spike before adding real worker calls.

### Dynamic Human-In-The-Loop Policy

Use more human review when:

- Model output differs across page styles or providers.
- Coordinate alignment cannot be proven by automated checks.
- Users report confusing controls, state labels, or privacy expectations.
- A new content type, presentation profile, or trigger policy is introduced.

Use less human review when:

- The same eval has passed repeatedly on unchanged representative fixtures.
- Human findings are predictable and can be encoded as automated checks.
- The task is backend-only and covered by deterministic unit/integration tests.

Every reduction in human review should be justified by an added automated eval or stable prior feedback file.

### Eval Feedback Files

Feedback files live under `docs/evals/content-ocr/`.

Required fields:

- Eval name, date, build artifact or branch reference, reviewer, and scope.
- Acceptance criteria used for the eval.
- Artifact list, including raw OCR JSON, normalized JSON, screenshots, overlay HTML/PNG, or test report paths.
- Per-sample result table with pass/fail/needs-review and short rationale.
- User feedback grouped as blocker, should-fix, and future/nice-to-have.
- Decision gate outcome and next action.
- Stable lessons to promote into `AGENTS.md`, a playbook, or a skill.

## Candidate OCR Workers

### PaddleOCR / PP-OCR

Recommended first spike and preferred production direction if quality is acceptable.

Advantages:

- Apache-2.0, suitable for normal production dependency and model review.
- Provides a conventional OCR pipeline with text detection and recognition.
- Better aligned with line/word overlay geometry than document-parser-only output.
- Can run as a remote worker while keeping heavy ML dependencies out of Web, Mobile, Desktop, and the main backend process.
- Word/character box output can be evaluated for direct word taps, but must not be trusted until visual alignment passes.

Risks:

- Comic speech bubbles, stylized lettering, SFX, dense backgrounds, and skewed panels may be weaker than manga-specialized detectors.
- Coordinate mapping may become ambiguous if orientation, unwarping, deskewing, or resizing transforms are enabled.
- CPU latency may be too high for production without worker queueing or GPU capacity.

Recommended use:

- Use as the first real baseline worker.
- Disable geometry-changing preprocessing initially unless the worker can prove coordinates are mapped back to original image pixels.
- Mark direct word geometry as provider-backed only after visual overlay validation.
- Compare PP-OCR line boxes and `return_word_box` outputs separately; label recognition-derived word geometry as approximate until proven otherwise.

### PaddleOCR-VL

Recommended as a parallel model spike, not the only first route.

Advantages:

- Apache-2.0 and distributed through PaddleOCR/Hugging Face model references.
- Strong document parsing and layout understanding may help with complex pages, signs, mixed text, or non-standard layouts.
- Can share the same remote worker boundary and app-owned normalization schema.

Risks:

- Output may be layout blocks, markdown, or generated text instead of stable line/word geometry.
- vLLM acceleration is only an internal recognition backend, not a complete overlay service.
- Model size, cold start, and GPU requirements may be higher than PP-OCR.

Recommended use:

- Run on the same page set as PP-OCR.
- Treat it as unsuitable for direct word taps unless returned word or line geometry aligns with original image pixels.
- If it only returns markdown/text or coarse blocks, keep it as an auxiliary OCR/parser candidate rather than the overlay baseline.
- Evaluate `block_bbox`, `block_content`, `block_order`, and layout shape mode output explicitly; do not treat markdown as geometry.

### manga-image-translator

Recommended only as an external/private quality benchmark.

Advantages:

- Has CLI, Docker, web/API modes, and a mature manga translation pipeline.
- Can use manga-specific detectors and may produce useful text-region JSON.
- Useful for quickly estimating the quality ceiling of comic-specific OCR pipelines.

Risks:

- GPL-3.0; do not copy, import, vendor, or bundle it into LumoraLingo.
- Very heavy dependency and Docker footprint.
- Designed for translation/inpainting/rendering, not a clean OCR overlay API.
- Public JSON may expose merged text regions rather than stable line/word geometry; deeper geometry may require patching.

Recommended use:

- Use only as a private benchmark or user/self-hosted external HTTP worker.
- Convert its output into `content-ocr-v1` for comparison.
- Do not make LumoraLingo depend on its internal project format.
- Learn from its queue/progress model, debug artifacts, and line/region grouping concepts without copying implementation details.

### ComicTextDetector + PaddleOCR

Technically strong for comic geometry, but blocked from direct integration by license risk.

Advantages:

- ComicTextDetector is purpose-built for comic/manga text detection and can return line polygons and region masks.
- Pairing it with PaddleOCR recognition may outperform PaddleOCR-only detection on speech bubbles and stylized text.
- Its detector output is a useful reference for original-image polygon alignment.

Risks:

- ComicTextDetector is GPL-3.0; do not import or bundle it into the main app, backend, desktop installer, or sidecar.
- Model weights and training data provenance need separate review.
- Crop, deskew, recognition, and coordinate back-mapping must still be implemented and tested.

Recommended use:

- Use as a private technical spike or optional user/self-hosted external worker only.
- If it proves materially better than PP-OCR, either keep it outside the distributed app or search for a permissively licensed detector alternative.
- Record its private benchmark output as block bboxes, line polygons, masks, orientation, and reading-order behavior, but do not copy its schema, model weights, or grouping logic.

### BallonsTranslator

Reference only; not recommended as a worker.

Advantages:

- Mature comic translation/editing UX with text block/project data.
- Useful for manual quality comparison and interaction ideas.

Risks:

- GPL-3.0.
- PyQt/GUI-heavy application, not a clean backend OCR API.
- Large dependency/model surface and internal project JSON is not a stable LumoraLingo contract.

Recommended use:

- Do not integrate into production.
- Use only as a reference or one-off offline quality benchmark.
- Borrow only high-level UX ideas such as manual correction, selected-region emphasis, opacity modes, and debug overlays; do not copy its `TextBlock` model, project JSON, PyQt editor code, or module wrappers.

### Other Open Source OCR References

Useful permissive or format references:

- hOCR, ALTO, and PAGE XML/OCR-D define durable page/block/line/word hierarchies, coordinate metadata, confidence fields, reading order, and alternative text hypotheses.
- EasyOCR and MMOCR demonstrate simple polygon-plus-text-plus-confidence provider outputs that are easy to normalize.
- docTR and Kraken expose document hierarchies with blocks, lines, and words, but may return relative coordinates or model-specific formats that require explicit conversion.
- Tesseract/OCRmyPDF are useful for text-layer and hOCR/TSV conventions, not as a first comic-quality baseline.
- PDF.js text layers are a useful overlay reference: absolute positioned spans above a visual page, recomputed by viewport scale, with performance caps and accessibility caution.

Recommended use:

- Use these projects as schema and normalization references, not as direct product dependencies unless separately reviewed.
- Add normalization fixtures for PaddleOCR-style JSON, EasyOCR triples, MMOCR polygons, hOCR-like data, and ALTO/PAGE-like hierarchy so providers cannot leak upstream schemas into Web or Mobile.
- Preserve optional hierarchy depth now (`regions[].lines[].words[]`) even if v1 only renders region or line hit targets.

## Licensing And Distribution Boundary

Comic OCR providers must be treated as separately licensed components. LumoraLingo must not copy, vendor, import, or bundle GPL-licensed comic OCR/translation projects such as `manga-image-translator`, `BallonsTranslator`, or `ComicTextDetector` into the FastAPI backend, mobile app, web app, Electron shell, desktop installer, or sidecar distribution.

GPL projects may be used only in these limited ways:

- private research baselines that are not distributed as part of LumoraLingo
- user/self-hosted external HTTP services configured by URL
- separately reviewed GPL worker distributions, only if license compliance and separation are explicitly approved

Do not add GPL projects as Python dependencies, import their modules from app code, copy their source, copy their model wrappers, or ship their Docker images/model artifacts with LumoraLingo.

GPL model weights, project JSON formats, training labels, detector wrappers, UI code, and Docker images are also excluded from LumoraLingo distributions unless a separate license-compliance review explicitly approves a different boundary.

Apache-2.0 candidates such as PaddleOCR and PaddleOCR-VL are acceptable production candidates only after normal review:

- pin exact package versions and model revisions
- record model hashes, model-card licenses, base model licenses, and any fine-tuning dataset caveats
- retain required third-party LICENSE/NOTICE files
- review native/GPU runtime dependencies before desktop or sidecar distribution
- keep heavy OCR runtimes out of the first desktop installer unless a separate package-size, dependency, and license review approves local OCR

Manga-specific fine-tunes, even when model cards declare Apache-2.0, require separate approval if their training data includes sources with redistribution or commercial-use constraints.

LaMa/inpainting and self-rendered translation are out of scope for lookup overlay v1. If text removal or translated image rendering becomes a future feature, evaluate it as a separate optional worker with its own code, model weight, font, and dataset license review.

## Recommended Architecture

Use a backend-owned Content OCR core with content-specific target resolvers and a remote self-hosted OCR worker as the first provider.

The Web and Mobile clients should never call PaddleOCR, PaddleOCR-VL, or any comic-specific OCR project directly. They call the app backend. The app backend authenticates the user, verifies access to the content target through the same path as content assets, resolves image bytes through a content-specific resolver, sends bounded image bytes to the configured OCR worker, normalizes the result, caches it when allowed, and returns a stable app-owned OCR schema.

This keeps API keys, internal OCR URLs, image extraction, archive path safety, EPUB/PDF internals, caching, and provider-specific parsing out of clients.

First-principles constraints:

- OCR starts from a trusted bounded image input, not from a provider-specific content type.
- The app must prove the user can access that image before cache lookup, byte extraction, or worker calls.
- OCR output is only useful to learning after the user explicitly chooses a token or phrase; passive overlay display must not log learning data.
- Geometry is interactive only when coordinates can be trusted in original image space.
- Heavy OCR runtime stays behind the backend/worker boundary; clients render results and initiate user actions only.
- V1 should solve the smallest complete loop: Comic target -> scan/cache -> overlay/token chooser -> lookup/logging. Future PDF, screenshot, text-layer, and EPUB expansions must reuse seams without forcing v1 to implement them.

Architecture pieces:

- `ContentOcrCore`: owns route orchestration, access checks, status, cache, worker calls, normalization, and OpenAPI models.
- `ContentOcrTargetResolver`: resolves `source_id + target` into safe metadata, fingerprint inputs, presentation hints, and later bounded image bytes only when a scan actually runs.
- `OcrImageInputResolver`: generic parent abstraction so future client screenshot OCR can share worker/normalizer logic without using content cache.
- `OcrWorkerProvider`: calls remote PaddleOCR/PP-OCR first; future providers normalize into the same schema.
- `OcrPresentationProfile`: tells clients whether to render image overlay, token chooser only, document text layer, capture overlay, or debug overlay.

First-version implementation should wire Comic and the generic Content OCR core. EPUB image/fixed-layout support should be designed in the same protocol and may be implemented after Comic without changing the API. PDF is protocol-reserved only.

### V1 Implementation Slice

Keep the first implementation narrow even though the protocol is generic.

Included in v1:

- Generic `content_ocr.py` route and OpenAPI models.
- Strict source/target identity builder and Comic target resolver.
- Fake OCR provider for tests and remote PP-OCR provider behind the backend.
- Per-target OCR cache store.
- Current-target Comic scan/status flow, with inline scan or minimal single-target job semantics depending on measured worker latency.
- Image overlay and token chooser presentation.
- Ephemeral OCR text correction inside the token chooser and lookup payload.
- Debug overlay for model spike and coordinate validation.

Excluded from v1:

- Whole-item batch scan endpoints and durable batch queue.
- PDF provider/rasterizer and PDF UI.
- Screenshot/client-capture OCR implementation.
- EPUB resolver implementation; the protocol must be EPUB-ready, but v1 execution stays Comic-first.
- `text_layer` and `capture_overlay` UI.
- Persisted per-user OCR corrections across sessions.
- Direct word taps unless provider-backed word geometry is visually validated.
- Inpainting, translation rendering, collocation detection, and full-document auto-scan.

This split is intentional: names, schema, and cache/job contracts are generic now; UI and resolver work stays focused on Comic first.

Phase 2 / v1.5 after the current-target loop is proven:

- Explicit whole-item batch OCR over supported targets.
- Durable job store, job target store, retry/cancel/progress UI, and queue priority promotion.
- Persisted user OCR corrections if users need edits to survive across sessions.

## Backend Design

### Route Placement

Add a focused route module under `app/api/routers/content_interfaces/`, for example `content_ocr.py`, and include it from `content.py`. Do not add OCR logic to bundle or asset routes.

Define Pydantic request/response models so OpenAPI and generated TypeScript types can represent the OCR contract.

Before Web or Mobile consumes the OCR API, regenerate and verify OpenAPI-derived TypeScript types with `pnpm turbo gen:types` so clients use the app-owned schema rather than provider-specific JSON.

### Capability Metadata

OCR capability is additive metadata on units/bundles. It should not alter existing asset, bundle, or progress contracts.

Suggested shape:

```json
{
  "metadata": {
    "content_profile": "image_pages",
    "capabilities": {
      "ocr": {
        "supported": true,
        "targets": ["page"],
        "default_trigger": "manual_current_target",
        "allowed_triggers": ["manual_current_target", "on_overlay_enabled", "prefetch_adjacent"],
        "phase2_allowed_triggers": ["manual_item_batch"],
        "presentation_profile": "image_overlay",
        "direct_word_tap": "requires_provider_geometry"
      }
    }
  }
}
```

Content-specific capability rules:

- Comic: supports `target.kind="page"` for all page refs and `presentation_profile="image_overlay"`; Phase 2 adds item-level batch over the whole comic item.
- EPUB `image_pages` / `fixed_layout`: future support for image page or fixed-layout page targets and `presentation_profile="image_overlay"`; Phase 2 or later can add item-level batch over supported image-backed pages.
- EPUB `mixed`: supports only explicit image blocks/pages in first design; prose blocks should not default to OCR.
- PDF: reserve `source_type="pdf"` and `target.kind="page"`; do not expose UI or implement provider in v1.
- Client screenshot capture: reserve `target.kind="client_capture"`; it is not content capability metadata and should not use shared content cache.

### Access Control

Every OCR endpoint must perform access checks before returning cached OCR text or starting a scan.

Required sequence:

- Authenticate with the same auth dependency style used by content asset routes.
- Parse `source_id` with `parse_source_id`.
- Validate that `source_type` is supported by a registered `ContentOcrTargetResolver`; reject malformed or non-canonical ids instead of accepting extra fields or alternate forms.
- Resolve the content item through the same provider/index path used for accessible content assets.
- Enforce target bounds from bundle metadata, page refs, image blocks, indexed unit metadata, or future PDF page metadata.
- Only after those checks, read cache or scan.

OCR text is extracted, searchable content. Treat it as at least as sensitive as the original page image.

OCR status must not become an authorization oracle. For inaccessible or non-existent content/targets, responses should not reveal whether cached OCR exists. Resolve access first, then return bounded user-safe errors.

### Canonical Source And Target Identity

OCR needs stricter identity validation than ad-hoc string parsing.

Rules:

- Use `parse_source_id` as a helper, but wrap it with OCR-specific canonical validation.
- Reject source ids with extra fields, missing unit indexes, unsupported source types, or non-canonical aliases.
- Build one canonical identity object before access checks, cache lookup, job creation, or byte extraction.
- Target identity must be derived from content metadata already exposed through bundle/unit APIs or server-side resolver metadata; clients must not invent archive entries, EPUB paths, PDF paths, or local paths.
- For Comic v1, canonical target identity is `source_type="comic"`, canonical `source_id="comic:{item_id}:0"`, `target.kind="page"`, and a server-normalized zero-based page index from `page_refs`. Wire JSON may encode the id as a string, but cache keys and bounds checks must use the normalized integer value. One-based page labels are display-only.
- For EPUB future support, canonical target identity should use bundle/block ids or stable provider target ids, not raw manifest hrefs.

Canonical identity builder output should include:

```json
{
  "source_type": "comic",
  "source_id": "comic:abc:0",
  "content_item_id": "abc",
  "unit_index": 0,
  "target": { "kind": "page", "id": "12", "index": 12 },
  "tenant_scope": "content-root-or-account-digest"
}
```

### Target Resolver

Backend target resolution should be generic:

```python
class ContentOcrTargetResolver:
    async def resolve_metadata(
        self,
        source_id: str,
        target: OcrTarget,
        user_id: int,
    ) -> ResolvedOcrTargetMetadata:
        ...

    async def read_image_bytes(
        self,
        resolved: ResolvedOcrTargetMetadata,
    ) -> ResolvedOcrTargetImage:
        ...
```

`ResolvedOcrTargetMetadata` should include source metadata, target metadata, media type, image dimensions when known, byte size when known, a safe source/manifest fingerprint digest, presentation profile, and trigger capability. It should not read/decompress full image bytes.

`ResolvedOcrTargetImage` should include bounded image bytes, actual image byte digest, media type, and verified dimensions. Only `POST /scan` and job workers should call `read_image_bytes`; `GET` cache/status should not.

Content-specific resolvers:

- `ComicOcrTargetResolver`: accepts only `target.kind="page"`; resolves `page_refs[index].asset_path`; preserves ZIP/CBZ path opacity and page bounds.
- `EpubOcrTargetResolver`: accepts image page, fixed-layout page, or explicit image block targets; resolves through public EPUB provider methods and `/api/content/asset` semantics, never raw container paths.
- `PdfOcrTargetResolver`: reserved for future image PDF/rasterized page support; not implemented in v1.
- `ClientCaptureOcrResolver`: future resolver for uploaded screenshot bytes with optional source context; it bypasses content target cache and uses no-store or per-user short TTL policy.

### API Surface

Recommended v1 endpoints:

```http
GET /api/content/ocr?source_id={source_id}&target_kind={kind}&target_id={id}
POST /api/content/ocr/scan
```

Reserved Phase 2 endpoints for explicit whole-item OCR:

```http
POST /api/content/ocr/batch-scan
GET /api/content/ocr/batch/{job_id}
DELETE /api/content/ocr/batch/{job_id}
```

`GET` is cache/status only and has no scan side effects.

POST request bodies should use discriminated target models instead of a loose free-form target object.

Single-target scan example:

```json
{
  "source_id": "comic:abc:0",
  "target": {
    "kind": "page",
    "id": "12"
  },
  "trigger": "manual_current_target"
}
```

Future EPUB image-block example:

```json
{
  "source_id": "epub:book-id:3",
  "target": {
    "kind": "image_block",
    "id": "block-img-7"
  },
  "trigger": "manual_current_target"
}
```

Response models should also be discriminated by status:

- `missing`: supported target, no valid OCR cache, no scan running.
- `queued`: job accepted but not running; includes authorized `job_id` and queue metadata.
- `scanning`: job running; includes authorized `job_id`.
- `ready`: includes normalized `content-ocr-v1` result.
- `no_text`: completed OCR with no usable text regions.
- `failed`: bounded failure code and retry eligibility.
- `unavailable`: capability or worker unavailable and no valid cache can be returned.

Status precedence: if authorized valid cache exists, return `ready` even when the worker is unavailable. Use `unavailable` only when no valid cache can be returned and new scanning is not available.

`POST /scan` is the only single-target scan trigger. It should be job-capable from the start:

- Return `ready` with OCR data if a valid cache entry already exists.
- Return `queued` or `scanning` with a stable job/status identifier when work is not complete.
- Return `failed` with bounded, user-safe error information when scanning fails.
- Single-flight concurrent scans per cache key to avoid duplicate OCR calls.

`POST /batch-scan` is a Phase 2 explicit user-triggered whole-item scan for supported targets:

```json
{
  "source_id": "comic:abc:0",
  "scope": { "kind": "item" },
  "target_filter": { "supported_only": true }
}
```

The backend derives item identity from canonical `source_id`. If a future request shape includes an explicit item id, it must reject mismatches before job creation.

Batch behavior:

- It scans the whole content item, not just the current unit/chapter.
- Comic enumerates all page refs.
- EPUB image-pages/fixed-layout enumerates all supported image-backed pages.
- EPUB mixed should initially support only current explicit image target unless target enumeration is proven safe.
- PDF and client capture do not support item batch in v1.
- Results are stored per target cache key; do not persist one giant whole-book OCR JSON.
- Re-running item batch should reuse ready cache entries and scan only missing or invalidated targets.
- Current visible target scans must have higher queue priority than adjacent prefetch and item batch work.

The first implementation may execute current-target scans inline in development, but the API contract should remain compatible with async single-target execution. Do not implement batch endpoints until durable job semantics are implemented.

Per-target statuses are:

- `unavailable`
- `missing`
- `queued`
- `scanning`
- `ready`
- `failed`

### Job Store And Queue Semantics

Production behavior needs explicit persistence before enabling durable queued scans or whole-item batch. V1 current-target scan may execute inline or use a minimal single-target job path, but it must not expose durable queue semantics unless the store behavior below exists.

Minimum store interfaces:

- `ContentOcrCacheStore`: per-target OCR result cache with unique canonical cache key.
- `ContentOcrJobStore`: scan and batch job ownership, status, timestamps, cancellation, and recovery state.
- `ContentOcrJobTargetStore`: per-target status for a batch job, retry count, failure code, and priority.
- `ContentOcrCorrectionStore`: per-user OCR text corrections that never mutate shared cache content.

For v1, `ContentOcrCacheStore` is required. `ContentOcrJobStore` and `ContentOcrJobTargetStore` become required before exposing queued/background or whole-item batch behavior. `ContentOcrCorrectionStore` is future unless persisted corrections are explicitly included.

Minimum persisted fields:

- Cache entry: `cache_key`, canonical source identity, target identity, image byte digest, engine signature, normalization signature, schema version, status, normalized result JSON, generated timestamp.
- Job: `job_id`, owner user id, source identity, scope, status, trigger, created/updated timestamps, cancel flag.
- Job target: `job_id`, target identity, priority, status, retry count, failure code, cache key when known, lease owner/expiry when running.
- Future persisted correction: user id, source identity, target identity, region/line id, corrected text, base engine signature, base cache key, created/updated timestamps.

Minimum uniqueness constraints:

- One ready cache entry per canonical cache key.
- One active scan lease per canonical cache key.
- One job target row per `job_id + target identity`.

Job ownership and authorization:

- Every job has an owner user id and canonical source identity.
- `GET /batch/{job_id}` and `DELETE /batch/{job_id}` must authorize both job owner and current content access before returning status.
- Shared cache reads still require content access on every request; job ownership alone is not enough to return OCR text.
- Job ids must not reveal source ids, target ids, or cache keys.

Single-flight and locking:

- Single-target scans should be single-flight per canonical cache key and engine/normalizer/schema signature.
- Cross-process deployments need DB uniqueness/advisory locks or equivalent store-level locking, not only in-memory maps.
- Batch jobs should not enqueue duplicate target work when a valid cache entry or active scan exists.

Queue priority:

- Priority 0: current visible target scan.
- Priority 1: adjacent prefetch for the current user/session.
- Priority 2: whole-item batch background targets.
- If the user navigates to a target currently queued as priority 2, promote it to priority 0 rather than enqueueing duplicate work.

Cancellation and retry:

- Canceling a batch marks queued targets canceled and attempts best-effort cancellation of active worker calls when supported.
- Canceling must not delete ready per-target cache entries.
- Retry failed should enqueue only targets with retry-eligible failure codes.
- `no_text` is a terminal successful status, not a failure, unless the user explicitly rescans.

Recovery:

- On backend restart, jobs stuck in `scanning` past a lease timeout should become retryable failed or queued according to store policy.
- Job target leases should prevent two workers from processing the same target concurrently.

### OCR Result Schema

Return geometry in original image coordinates only when the worker has verified that its coordinates align with the original image. Otherwise return text without interactive geometry or mark geometry as unusable.

Suggested shape:

```json
{
  "source_type": "comic",
  "source_id": "comic:abc123:0",
  "target": {
    "kind": "page",
    "id": "0",
    "label": "Page 1"
  },
  "status": "ready",
  "image_width": 1200,
  "image_height": 1800,
  "schema_version": "content-ocr-v1",
  "engine_signature": "sha256:...",
  "normalization_signature": "sha256:...",
  "generated_at": "2026-06-06T00:00:00Z",
  "presentation_profile": "image_overlay",
  "trigger_policy": {
    "default": "manual_current_target",
    "allowed": ["manual_current_target", "on_overlay_enabled", "prefetch_adjacent"],
    "phase2_allowed": ["manual_item_batch"]
  },
  "source_context": {
    "source_type": "comic",
    "source_id": "comic:abc123:0",
    "anchor": { "kind": "page", "index": 0 }
  },
  "coordinate_space": "original_image_pixels",
  "coordinate_origin": "top_left",
  "coordinate_unit": "pixel",
  "geometry_backprojected": true,
  "preprocessing_applied": ["orientation_classification"],
  "transform_history": ["none"],
  "diagnostics": {
    "latency_ms": 1830,
    "dropped_invalid_region_count": 0,
    "truncated": false
  },
  "regions": [
    {
      "id": "r0",
      "text": "Example speech bubble text.",
      "reading_order": 0,
      "reading_order_path": [0],
      "bbox": { "x": 100, "y": 200, "width": 400, "height": 120 },
      "polygon": [[100, 200], [500, 200], [500, 320], [100, 320]],
      "confidence": 0.92,
      "detection_confidence": 0.93,
      "recognition_confidence": 0.92,
      "recognition_quality": "provider",
      "geometry_quality": "provider",
      "geometry_source": "line_detector",
      "provider_granularity": "line",
      "interaction_granularity": "region_token_chooser",
      "text_consistency": "normalized",
      "lines": [
        {
          "id": "r0l0",
          "text": "Example speech bubble text.",
          "reading_order": 0,
          "bbox": { "x": 100, "y": 200, "width": 400, "height": 120 },
          "polygon": [[100, 200], [500, 200], [500, 320], [100, 320]],
          "confidence": 0.92,
          "geometry_quality": "provider",
          "geometry_source": "line_detector"
        }
      ],
      "words": [
        {
          "id": "r0w0",
          "text": "Example",
          "bbox": { "x": 105, "y": 210, "width": 95, "height": 28 },
          "polygon": [[105, 210], [200, 210], [200, 238], [105, 238]],
          "confidence": 0.95,
          "geometry_quality": "provider",
          "geometry_source": "word_detector"
        }
      ]
    }
  ]
}
```

Normalization rules:

- Use `content-ocr-v1` for the app-owned schema. Provider names such as PaddleOCR, EasyOCR, hOCR, ALTO, and ComicTextDetector must not leak as client contracts.
- Include `source_type`, `source_id`, and `target` for content-backed OCR. Include optional `source_context` for client-capture OCR when the screenshot was taken from a known content location.
- `target.kind` should support `page`, `image_block`, `image_asset`, `fixed_layout_page`, and future `client_capture`; first implementation should use only the kinds supported by registered resolvers.
- `presentation_profile` controls client rendering, not OCR engine behavior. Initial usable values are `image_overlay`, `token_chooser_only`, `text_layer`, `capture_overlay`, and `debug_overlay`.
- `trigger_policy` controls user-visible scan actions. V1 allowed trigger names are `manual_current_target`, `on_overlay_enabled`, and `prefetch_adjacent`; Phase 2 adds `manual_item_batch`, and full-item scanning is allowed only after explicit user action.
- Preserve provider polygons when available, and provide clipped axis-aligned bboxes as a fallback for layout and hit targets.
- Define coordinate origin as top-left of the original image, and define bbox shape as `{ x, y, width, height }` in the declared coordinate unit.
- Clip invalid boxes to image bounds and drop boxes with non-positive area.
- Normalize confidence to `0..1`; keep raw provider confidence only in optional debug metadata because upstream formats mix `0..1`, `0..100`, and engine-specific scores.
- Preserve the hierarchy `regions[].lines[].words[]` when available; v1 may duplicate line-only data into region-level fields for simpler clients, but line ids should remain stable so context and provenance are traceable.
- Keep deterministic region, line, and word ids within a scan result based on reading order and parent ids.
- Include `engine_signature`, a hash of provider id, model version, pipeline version, worker code version, language hints, preprocessing flags, prompt/mode, and other output-affecting config.
- Include `normalization_signature`, a hash of backend normalization code/schema rules so cache invalidation can happen independently of OCR engine changes.
- Keep provider/model internals out of the stable client contract unless exposed as optional debug metadata.
- Use explicit geometry source labels such as `line_detector`, `layout_block`, `word_detector`, `recognizer_derived_word`, `estimated_from_line`, or `none`.
- If word boxes are estimated or recognition-derived from line boxes, mark them `geometry_quality="estimated"` or `geometry_source="recognizer_derived_word"`. Estimated or recognition-derived word geometry should not enable direct word taps by default.
- Mark `geometry_backprojected=false` whenever preprocessing, tiling, rotation, upscaling, unwarping, or deskewing cannot be proven to map back to original image pixels; clients must render non-interactive text or token chooser without positioned targets in that case.
- When provider text hierarchy is inconsistent, preserve the provider text but mark `text_consistency="provider_inconsistent"` and prefer explicit line text for lookup context.
- Support optional alternatives at region/line/word level later for multiple OCR hypotheses, but do not require them in v1.

### Provider Abstraction

Add an app-level OCR provider interface with at least:

```python
class ContentOcrProvider:
    async def scan_image(
        self,
        image_bytes: bytes,
        media_type: str,
        *,
        language_hint: str | None,
        mode: str = "ocr",
    ) -> ContentOcrProviderResult:
        ...
```

Initial provider:

- `remote_paddleocr`: calls a configured remote OCR worker endpoint that runs PaddleOCR/PP-OCR with OCR-only configuration.

Future providers:

- `remote_paddleocr_vl`: calls a configured remote OCR worker endpoint that runs the full PaddleOCR-VL pipeline for comparison or future use.
- `local_paddleocr`: local sidecar or in-process only if dependency isolation and deployment allow it.
- `remote_generic_ocr`: any service that can normalize into the same app schema.

### OCR Worker Contract

The OCR worker is a separate service boundary.

Recommended worker request:

```http
POST /ocr/content-image
Content-Type: multipart/form-data
```

Fields:

- `image`: target image bytes
- `language_hint`: optional hint from content metadata, user setting, or `unknown`
- `mode`: `ocr`

Do not send user credentials to the worker. Avoid sending `source_id`, target ids, page indexes, archive paths, EPUB paths, PDF paths, or screenshot context by default. If tracing metadata is sent in a trusted deployment, classify it as content metadata and redact it from worker logs.

Recommended worker response should include regions/lines, optional words, dimensions, coordinate-space metadata, preprocessing flags, quality metadata, and worker/model metadata. The app backend still validates and normalizes it.

The backend should not blindly trust worker-returned signatures. Use a backend-owned `EngineSignatureProvider` that computes or verifies `engine_signature` from configured provider id, worker `/metadata`, model ids/revisions/hashes, pipeline version, language hints, preprocessing flags, prompt/mode, and worker code version. If worker metadata is missing or incompatible with the expected schema version, reject the scan or mark the provider unavailable.

Serving an already-valid cache entry must not require live worker `/metadata`. Cache entries store the engine signature and normalization signature used at generation time; worker metadata is needed for new scans and compatibility checks, not for returning previously validated OCR after access checks.

Recommended worker operational endpoints:

- `GET /readyz`: returns model-loaded status, device, warmup state, and whether inference is currently available.
- `GET /metadata`: returns provider id, package version, model ids/revisions/hashes, supported languages, max image dimensions, max response schema version, preprocessing modes, and default parameter values.

Worker implementation requirements:

- Load models once at process startup or first warmup, not per request.
- Keep synchronous model inference out of async request loops; use process/thread isolation or an explicit work queue.
- Enforce global concurrency limits based on safe CPU/GPU capacity, not client request count.
- Make repeated scan requests idempotent for the same image digest and engine signature; return the existing job/status instead of enqueueing duplicates.
- Return structured failure codes such as `timeout`, `oom`, `unsupported_image`, `image_too_large`, `no_text`, `provider_error`, and `response_truncated`.
- If preprocessing changes pixels, either return original-image coordinates with `geometry_backprojected=true` or return enough transform metadata for backend remapping; otherwise mark geometry unusable.

### Worker Security

Remote worker calls must be constrained:

- URL comes only from server configuration.
- Allow only `http`/`https` schemes.
- Do not follow redirects unless explicitly justified.
- Use connect, read, and total timeouts.
- Cap response size.
- Use an OCR-worker API key or mTLS if deployed across hosts; never reuse user credentials.
- Keep TLS verification on by default for `https`.
- Redact image bytes, OCR payloads, API keys, and local paths from logs.
- Limit queued jobs per backend/user scope to prevent one user from monopolizing OCR capacity.

### Cache And Invalidation

OCR cache can be shared across users only after per-request access checks. The cache itself must not become an authorization oracle.

Cache key inputs:

- tenant/content-root/account scope digest when applicable
- `source_type`
- `source_id` or stable content item id
- target kind and target id
- manifest/source version digest
- actual image byte digest after bounded image read when scan occurs
- non-reversible safe fingerprint digest, not raw `resolved_path`, archive entry name, EPUB path, or PDF path
- `engine_signature`
- `normalization_signature`
- OCR schema version

Exact cache key shape should be deterministic, for example:

```txt
sha256(
  tenant_scope_digest
  + source_type
  + canonical_source_id
  + target_kind
  + normalized_target_id
  + manifest_or_source_digest
  + image_byte_digest
  + engine_signature
  + normalization_signature
  + schema_version
)
```

The actual image byte digest is required before writing a ready cache entry. For `GET` status before bytes are read, the resolver may use metadata/source digest to find existing candidate entries, but it must not return stale OCR text if the source image changed.

V1 Comic cache-read rule:

- If the manifest/source fingerprint is strong enough to prove the current page image identity without reading bytes, `GET` may return `ready` from cache.
- If identity cannot be proven from safe metadata, `GET` should return `missing` and require `POST /scan` to read bytes and verify image digest before returning OCR text.
- Do not read/decompress full image bytes from `GET` only to validate cache; keep heavy I/O in scan/job paths.

Do not persist the current manifest fingerprint object directly, because it may contain `resolved_path`. Store only a non-reversible digest of safe fingerprint fields.

Cache granularity:

- Single target cache is authoritative.
- Current-target scan, adjacent prefetch, and explicit item batch all read/write the same target cache entries.
- Item batch jobs store progress and per-target statuses; they must not persist one large whole-item OCR result blob.
- Client screenshot capture must not use shared content OCR cache. It should be no-store by default or use a short per-user TTL if a later UX requires retry/status.

Storage can be DB-backed JSON or file-backed JSON under `CONTENT_ROOT/cache`. Either way:

- Every cache read must follow the access-control sequence above.
- Cache files should not be web-served directly.
- Missing or inaccessible source content should not return stale OCR text.
- OCR API responses should use private/no-store or otherwise explicit cache headers; do not inherit public image asset cache behavior.
- Retention/deletion behavior is a production launch blocker because OCR text is extracted readable content and may be shared across users after access checks.

Retention/deletion minimum:

- If a local content item is deleted or its source digest changes, matching OCR cache entries become invalid.
- If a user removes access to a subscribed/downloaded content item, shared cache may remain physically present only if future access checks still gate every read; user-specific corrections and job history should be deleted or hidden from that user scope.
- Per-user OCR corrections should follow user-data deletion rules and must be removable independently of shared OCR cache.
- Screenshot/client-capture OCR is no-store by default and should not survive beyond the active operation in v1 design.

### Backend I/O And Limits

- Run blocking ZIP/image operations through `run_in_threadpool` from async routes.
- Run blocking EPUB/PDF image extraction or rasterization through `run_in_threadpool` or provider-owned worker boundaries if those formats are added.
- Validate target `byte_size` and dimensions from manifest metadata before reading/decompressing when available.
- Enforce maximum image bytes and dimensions.
- Enforce compressed and decompressed size limits, decompression ratio limits, archive/container read timeouts, and worker upload limits to reduce ZIP/EPUB/PDF bomb and oversized-target risk.
- Define behavior for animated or uncommon image inputs such as GIF, WebP, and AVIF: reject them, scan a single normalized frame, or convert them server-side while preserving the coordinate-space contract.
- Enforce worker request timeout and maximum response payload size.
- Enforce maximum regions, lines, words, polygon points, text bytes per region, total recognized text bytes, and total normalized JSON bytes.
- If a worker output exceeds limits, return `failed` or `truncated` with bounded user-safe information; do not silently drop large portions of OCR text without a diagnostic.
- Return bounded user-safe errors and keep detailed provider errors in redacted server logs.

## Deployment Feasibility

The implementation plan must include a deployment matrix before enabling a real OCR worker in production:

- local development on Windows without GPU
- local development through Docker/Linux with GPU
- desktop sidecar feasibility
- production Linux GPU worker
- CPU fallback and expected latency
- offline/unavailable worker behavior

Record model download size/time, Docker image size, cold start, warm latency per target, VRAM/RAM use, and safe concurrency. If the worker is unavailable, clients should show OCR unavailable and keep normal reading functional.

## Primary User Journeys

### First Run On A Supported Target

1. User opens a supported visual reading target, for example a Comic page.
2. Reader shows a compact OCR entry point, not an always-on overlay.
3. If no OCR cache exists, the entry point says a plain-language state such as `Text recognition available` and offers `Scan this page`.
4. Before the first remote scan, show brief privacy copy: the page image may be sent to the configured OCR worker; extracted text may be cached for this content after access checks; normal reading still works without OCR.
5. User scans the current target.
6. While scanning, show progress/spinner and keep page navigation usable.
7. When ready, show overlay in conservative `outline` or `soft` mode and explain that tapping a recognized region lets the user choose a word or phrase to look up.

### Cache Ready

1. User opens a target with valid cached OCR.
2. OCR state is immediately `Ready`; user can toggle overlay without rescanning.
3. Do not prompt to rescan unless cache is stale because engine, normalization, source image digest, or schema version changed.
4. Optional debug/admin UI may show `last scanned` and engine metadata; normal UI should not expose engine internals.

### Current Target Scan

1. User taps `Scan this page/image` or enables OCR overlay when `on_overlay_enabled` is allowed.
2. If the target is already ready, show overlay immediately.
3. If the target is queued/scanning, show current status and avoid duplicate scan requests.
4. If no text is found, show `No text found on this page` and keep retry available only if useful.
5. If scanning fails, show a bounded error and `Retry this page`.

### Phase 2 / V1.5 Whole-Item Scan

1. User chooses `Scan whole item` / `Scan whole comic` / `Scan all supported images` from a secondary action or overflow menu.
2. If the item exceeds a configured target threshold, show confirmation with target count and rough time/capacity warning when known.
3. Backend creates a batch job over supported targets only.
4. UI shows progress, for example `12 / 86 scanned`, failed count, and actions for `Pause/Cancel`, `Retry failed`, and `View ready pages now` when supported by backend state.
5. Ready targets can be used immediately while the batch continues.
6. Cancel keeps already-ready target cache entries and stops queued future work; active worker cancellation is best-effort and should be described as such if exposed.
7. Re-running whole-item scan reuses ready cache and fills missing or invalidated targets.

### Partial Failure And Worker Unavailable

- Distinguish `No text found` from `Failed`; the former is a successful OCR result with empty regions, the latter is an error.
- Whole-item jobs should expose failed target count and a retry-failed action.
- In v1, if the worker is unavailable, valid cached OCR remains usable after normal access checks; otherwise new scans are disabled with a retry-later message.
- Do not show queued scan promises while the worker is unavailable unless durable queue/recovery semantics are implemented.
- Normal reading must continue in every OCR failure/unavailable state.

### Learning Lookup Transparency

- OCR text is not logged to vocabulary history when a region is merely displayed or a token chooser is opened.
- Logging starts only after the user explicitly selects a token or phrase for lookup.
- If the user edits OCR text before lookup, lookup context and logs should indicate that user-corrected text was used.
- Normal UI copy should say this plainly; it should not expose terms like `geometry_source` or `engine_signature`.

## User-Facing OCR State Model

Backend states can stay technical, but clients need stable user-facing states:

| User State | Meaning | Primary Action |
| --- | --- | --- |
| `Unavailable` | OCR capability or worker is not available and no valid cache can be returned | Keep reading; retry later |
| `Not scanned` | Target is supported but no valid OCR cache exists | Scan this page/image |
| `Queued` | Scan request accepted but not running | Show position/status; allow cancel if job-owned |
| `Scanning` | OCR is running for this target | Show progress/spinner; avoid duplicate scan |
| `Ready: overlay` | OCR result has trusted geometry in original image coordinates | Toggle overlay; tap a region, then choose text |
| `Ready: text only` | OCR text is available but geometry is absent or untrusted | Open recognized-text list or token chooser |
| `No text found` | OCR completed with no usable text | Retry optional; no overlay |
| `Failed` | OCR attempt failed | Retry current target; show bounded reason |
| `Partially ready` | Whole-item job has some ready and some pending/failed targets | View ready pages; inspect/retry failed |
| `Canceled` | User canceled a batch or queued scan | Keep ready cache; allow resume/retry |

For `Ready: text only`, show recognized regions or lines in a list and open the same token chooser/lookup flow after the user selects a line. Copy should use product language: `text recognition`, `scan this page`, `scan whole item`, `no text found`, and `try again`, not `OCR target`, `batch`, or `provider geometry` in normal user flows.

## Trigger Strategy And User Journeys

Supported trigger names:

- `manual_current_target`: user explicitly scans the current page/image/block.
- `on_overlay_enabled`: user enables OCR overlay and the current target scans if missing.
- `prefetch_adjacent`: after the current target is ready, scan nearby targets while overlay remains enabled.
- `manual_item_batch`: Phase 2 trigger where the user explicitly scans all supported targets in the current content item.

First-version trigger rules:

- No whole-item OCR in v1.
- Comic v1 can show `Scan current page` and `Show/Hide OCR`; Phase 2 can add `Scan whole comic`.
- EPUB image-pages/fixed-layout can show `Scan current image/page`, `Scan all supported images/pages`, and `Show/Hide OCR` once resolver support exists.
- EPUB mixed should start with current explicit image target only unless safe target enumeration is implemented.
- Future image PDF can reuse `manual_current_target` and `manual_item_batch` after PDF page rasterization/provider support exists.
- Future screenshot OCR is shortcut/user-gesture triggered only and does not support item batch.

Phase 2 rule: no automatic whole-item OCR. Whole-item scan must be explicitly started by the user.

Phase 2 whole-item OCR journey:

- User opens a supported content item.
- User clicks `Scan whole item` / `Scan whole comic` / `Scan all supported images`.
- Backend creates an item-level batch job over supported targets.
- Frontend shows progress such as `12 / 86 scanned`, `2 failed`, `Pause/Cancel`, and `View ready pages now`.
- Completed targets become usable immediately; the user does not need to wait for the full batch.
- If the user navigates to a target already queued in a low-priority batch, current target scan should be promoted ahead of background work.
- Re-running the batch should reuse valid cache and scan only missing or stale targets.
- Large items should require confirmation with expected target count and rough latency if known.

Queue priority:

1. Current visible target scan.
2. Current user's adjacent prefetch.
3. Whole-item batch background targets.

## Future Extension: Client Capture OCR

The generic OCR core should leave room for user-triggered screenshot OCR, such as a Desktop shortcut, Mobile in-app capture action, or future Web selected-area capture where browser permissions allow it.

This is not content-backed OCR. It should use a separate input shape:

```json
{
  "target": {
    "kind": "client_capture",
    "id": "session-local-capture-id"
  },
  "source_context": {
    "source_type": "comic",
    "source_id": "comic:abc:0",
    "anchor": { "kind": "page", "index": 12 }
  },
  "presentation_profile": "capture_overlay"
}
```

Design rules:

- Reuse OCR worker, provider normalization, result schema, token chooser, and dictionary lookup logic.
- Do not use `ContentOcrTargetResolver`; use `ClientCaptureOcrResolver` with authenticated uploaded image bytes.
- Do not put screenshot OCR into shared content cache. Default to no-store or short per-user TTL only.
- Do not log screenshot bytes, OCR text, window titles, local paths, or worker payloads.
- If `source_context` exists, learning logs may preserve it as context. If absent, treat lookup as temporary or use a distinct `source_type="screen_capture"`.
- Do not implement shortcut capture in v1; the protocol only reserves the extension point.

## Web Design

Add Content OCR client support without changing existing content asset URLs. First Web integration should land in `ComicReaderView.tsx`, but the OCR API/client state should be content-generic so EPUB image/fixed-layout surfaces can reuse it later. OCR fetches should use existing API client/base-url conventions rather than raw hardcoded `/api` fetches, so desktop backend override and multi-account routing continue to work. Comic images continue using `buildContentAssetUrl`.

Client rendering should dispatch by `presentation_profile`:

```ts
switch (ocr.presentation_profile) {
  case "image_overlay":
    return <ImageOcrOverlay />;
  case "token_chooser_only":
    return <OcrTokenChooserOnly />;
  case "text_layer":
    return <DocumentOcrTextLayer />;
  case "capture_overlay":
    return <CaptureOcrOverlay />;
}
```

First version should implement `image_overlay` and `token_chooser_only`; `text_layer` and `capture_overlay` remain protocol-reserved.

### Overlay Rendering

- Render an absolute overlay above each visible page image.
- Map coordinates from the actual `HTMLImageElement.getBoundingClientRect()` plus `naturalWidth`/`naturalHeight`, not from container size alone.
- Recompute mapping on image load, reader-mode changes, fit-mode changes, resize, and scroll-page lazy mount/unmount.
- Preserve optional polygon geometry for future visual highlighting, but use clipped bboxes for first-version hit targets.
- Keep raw geometry for visual/debug overlays and use expanded rendered hit rects for click/tap targets so tiny OCR boxes remain usable.
- If expanded hit rects overlap, prefer the smaller/higher-confidence target only when it does not conflict with the active selected region; otherwise fall back to region token chooser.
- Use `pointer-events-none` on the overlay container and `pointer-events-auto` on clickable text elements.
- Provide overlay display modes: `hidden`, `outline`, `soft`, and `focus/debug`. The normal reader should default to conservative outlines or soft translucent highlights rather than covering original comic text.
- Mark low-confidence regions conservatively, for example muted/dashed in debug mode, and force token chooser/correction rather than direct word taps.
- Avoid screen-reader spam from dozens of positioned OCR spans. Positioned hit targets should be presentational by default; a later accessibility path can expose a separate page OCR transcript/action sheet.
- Cap rendered overlay nodes per page and render only visible or near-visible pages.

Paged stacking contract:

- OCR clickable elements must sit above the existing left/right page navigation hit zones.
- Bottom reader controls remain above OCR or have a pointer-safe exclusion area.
- `WordInspector` remains above all reader layers.
- Tests must cover clicking OCR text over left/right navigation zones and assert lookup wins over page turn.

Layer names should be explicit in code/tests: target image, OCR visual/debug layer, OCR hit layer, page navigation zones when present, bottom controls, token chooser, and dictionary inspector/modal.

### Debug Overlay

Add a development/debug overlay mode before production OCR rollout. It should draw the original page plus normalized OCR data:

- region bboxes and polygons
- line polygons
- word boxes when present
- reading-order labels
- confidence values
- geometry quality and geometry source labels
- coordinate-space badge
- clipped and dropped-box counts
- rendered image rect, natural dimensions, scale, and offsets

The debug view should export normalized `content-ocr-v1` JSON and raw provider JSON for the current target so model-spike results can be compared without adding provider-specific data to product clients. Raw provider JSON export is dev/admin/debug-only and must never be part of normal product payloads.

### Lookup Flow

For direct word taps, only render clickable word targets when `geometry_quality="provider"`, `geometry_source="word_detector"`, and `provider_granularity` supports words. Recognition-derived or estimated word boxes can be visualized but should use the region/line token chooser by default.

For line/region-only OCR, clicking a region opens the first-version token chooser. The chooser shows the recognized OCR line/region text split with the same tokenization rules used for lookup, lets the user select one token or phrase, and only then calls `handleWordClick`. The dictionary context remains the full OCR region/line text. Closing the chooser does not log vocabulary.

The chooser is intentionally simple:

- Web: a small anchored popover near the clicked region, below `WordInspector` and above page controls.
- Mobile: a compact bottom sheet above Comic controls.
- Both platforms show the OCR region text and tappable tokens.
- Both platforms support phrase selection by range or sequential chip selection, because OCR often merges short comic phrases.
- Both platforms include an `Edit OCR text` action for obvious recognition mistakes before lookup. Corrected text is per-lookup metadata in v1 and must not mutate the shared OCR cache.
- Both platforms suppress logging until a token is explicitly selected.
- Estimated word boxes may visually highlight the line, but do not create direct word tap targets by default.

When word targets are rendered, reuse Reading's DOM data contract:

- `data-word`
- `data-sentence`
- optional `data-key-word`

`resolveReadingClickAction` reads `target.dataset.word` directly. Therefore OCR word targets must either be leaf clickable elements with no pointer-receiving children, or the Comic overlay must add a `closest("[data-word]")` adapter before delegating.

On selection, call `useWordExplainer.handleWordClick(word, sentence, keyWord, { sourceType, sourceId })` and mount `WordInspector` with the same content source metadata. The host reader must provide `WordInspector` callbacks including close, audio playback if supported, Mark Known, and Add to Review behavior if exposed.

Lookup metadata should include the selected token or phrase, OCR region id, optional OCR line id, OCR text version (`provider` or `user_corrected`), confidence/quality flags when available, and the full provider or corrected region/line context as `context_sentence`.

### Keyboard Behavior

- Keep existing page navigation shortcuts when no dictionary/inspector or interactive control is active.
- Add `O`/`o` to toggle OCR overlay visibility.
- Ignore modifier shortcuts with `ctrlKey`, `metaKey`, or `altKey`.
- `Escape` closes `WordInspector` first. If no inspector is open, it hides the OCR overlay.
- If the token chooser is open, `Escape` closes the chooser before hiding the OCR overlay. If `WordInspector` is open, it still has first priority.
- Shortcut guards should ignore inputs, textareas, contentEditable nodes, buttons, links, selects, and active inspector controls.
- While `WordInspector` is open, arrow/space page navigation should be disabled unless explicitly re-enabled through a focused reader shortcut mode.

## Mobile Design

Add Content OCR support to Mobile with first integration in `ComicReaderScreen.tsx`. Shared mapping and token-chooser logic should be content-generic so EPUB image/fixed-layout screens can reuse it later.

### Overlay Rendering And Coordinate Mapping

Implement coordinate mapping as shared helpers with unit tests for each render mode:

- scroll mode: image rect is the rendered `ScrollComicPage` image rect; current implementation uses `contentFit="fill"` and dimensions derived from page metadata.
- paged fit-width: image is inside a vertical `ScrollView`; width is canvas width minus padding and height is derived from aspect ratio.
- paged fit-page: image uses `contentFit="contain"` inside a fixed viewport box and may have horizontal or vertical letterboxing.

Mapping helper inputs should include original OCR image dimensions, page metadata dimensions, rendered container width/height, fit mode, reader mode, and measured image/container layout. Outputs should include scale, offsetX, offsetY, and rendered bbox.

If page metadata is missing or disagrees with OCR image dimensions, prefer measured image/natural dimensions when available and fall back to non-interactive overlay until geometry is trustworthy.

If normalized OCR marks `geometry_backprojected=false`, `coordinate_unit!="pixel"`, `coordinate_space!="original_image_pixels"`, or image dimensions disagree beyond a small tolerance, Mobile should show OCR text through the token chooser/list only and avoid positioned hit targets.

When polygons exist, prefer polygon-aware hit testing for selected-region emphasis and debug mode. Bbox hit rects remain the v1 fallback, expanded to a minimum mobile tap size and clipped to the rendered image rect.

### Paged Touch Priority

Current Mobile paged mode has invisible left/right page navigation zones over the page. OCR word/region touch targets must win when text is tapped.

Use this first-version strategy: while OCR overlay is active, remove the invisible left/right page tap zones from hit testing and rely on swipe gestures plus visible previous/next buttons for page navigation. Do not rely on `disabled` alone for React Native `Pressable`s, because an absolutely positioned disabled view can still remain the top hit-test layer. Implement this by not rendering those zones while OCR is active or by setting `pointerEvents="none"` on the zone containers. This avoids responder ambiguity between OCR text and full-page invisible `Pressable`s. Bottom controls remain above OCR, and OCR targets/token chooser remain above the page image. Tests should cover an OCR target in the left/right third and assert dictionary opens without page navigation.

### Scroll Touch Guard

Scroll-mode OCR must not open the dictionary during normal vertical scrolling.

Use a reusable touch guard equivalent to Native Reading rather than a minimal `onPress`:

- record press-in time and coordinates
- cancel on movement over threshold
- track active drag and momentum from `FlatList` scroll callbacks
- defer commit briefly to catch late scroll events
- suppress duplicate commits
- suppress recently canceled presses

Add tests based on Native Reading's late scroll-signal cases.

### Dictionary Wiring

Use the mobile dictionary flow:

- `apps/mobile/src/hooks/useWordExplainer.ts`
- `apps/mobile/src/components/DictionaryModal.tsx`
- source metadata `{ sourceType, sourceId }` from the OCR result or host content screen, for example `{ sourceType: "comic", sourceId: getComicSourceId(itemId) }`

Store the selected OCR lookup source metadata in `ComicReaderScreen` and pass the same metadata to `DictionaryModal`; `useWordExplainer` does not expose lookup source back to callers.

Pass real callbacks to `DictionaryModal`, including `onMarkAsKnown` and `onAddToReview`. Do not omit `onAddToReview`, because the modal footer currently falls back to `onMarkAsKnown` when it is absent.

### Mobile Toggle

Mobile has no general Reading keyboard shortcut framework. First version should provide a visible OCR toggle in the top bar or as a small floating control, not by crowding the existing bottom progress controls. The control should show page OCR state: unavailable, scanning, ready, or failed.

Hardware keyboard support is a later enhancement.

## Highlight And Learning Integration

- OCR lookups should log vocabulary with the actual content `source_type` and `source_id` only after explicit user selection/tap.
- Avoid logging low-quality estimated tokens by default.
- Existing unfamiliar-item aggregation can include OCR lookups through `VocabLearningLog`.
- First version supports region/line context plus token chooser. Direct word taps depend on verified provider word geometry.
- Collocation detection/highlighting is a later enhancement because it requires stable sentence grouping and word indexes from OCR.
- Mark Known should update user proficiency and hide known words client-side. It must not mutate shared OCR cache content.
- If users edit OCR text before lookup in v1, use the corrected text for that lookup payload only and do not mutate shared OCR cache.
- Future persisted corrections, if added, must store correction metadata separately from the shared OCR cache: `corrected_text`, `is_user_corrected`, `correction_source`, `base_region_id`, `base_engine_signature`, `corrected_at`, and user scope.
- Vocabulary logs should capture the exact selected token/phrase and whether context came from provider OCR or user-corrected OCR text.
- OCR lookup metadata should include `source_context.target`, optional `ocr_region_id`, optional `ocr_line_id`, `ocr_text_version`, and geometry/confidence flags.
- EPUB image/fixed-layout OCR should log as `source_type="epub"` with the EPUB `source_id`, not as a generic image source.
- Future screenshot OCR may include optional `source_context` if the capture came from known content. Without source context, it should be temporary lookup-only or use a distinct `source_type="screen_capture"` rather than pretending to be content-backed OCR.

## Loading Strategy

First version should use lazy current-target scanning:

- `GET` status/cache for the current target when overlay is enabled
- `POST /scan` for the current target on explicit overlay activation or retry
- prefetch adjacent targets only after current target is ready and only while overlay remains enabled
- cancel or ignore stale prefetch results after page/source/overlay changes
- avoid scanning the whole item automatically
- back off prefetch when worker status is queued/scanning for the current target, when the worker reports limited capacity, or when the user disables the overlay

Phase 2 adds `POST /batch-scan` for explicit whole-item OCR when the content capability allows `manual_item_batch`.

Web and Mobile should render overlays only for visible or near-visible pages to avoid large DOM/RN trees.

## Non-Goals

- No RAR/7z/MOBI support.
- No PDF provider/rasterizer implementation in v1; only keep protocol space for future image/rasterized PDF pages.
- No archive entry name exposure to clients.
- No change to comic progress persistence.
- No change to EPUB progress persistence.
- No sentence-study enrollment for comics in the first version.
- No whole-item OCR batch processing in v1. Explicit user-triggered item batch is a Phase 2 feature for supported content targets.
- No client screenshot OCR implementation in v1; only keep the future `client_capture` extension in the design.
- No guaranteed collocation detection on OCR text in the first version.
- No direct word taps unless provider-backed word geometry is validated on real visual reading pages; line/region-only OCR uses token chooser instead.

## Open Risks

- PaddleOCR-VL may not be the best model for speech bubbles and stylized comic fonts.
- OCR latency may require a production job queue even if development uses inline execution.
- Coordinate normalization may be invalid if provider coordinates refer to preprocessed/rotated/unwarped images.
- Overlay readability may conflict with original text. The UI should allow quick hiding and should keep opacity/background conservative.
- Mobile scroll/pan conflicts remain the highest interaction risk.
- Long-strip comic tiling may create stitched coordinate errors that only appear on full-height pages.
- Per-user OCR corrections can become sensitive extracted text and need retention/deletion rules before shared or sync behavior expands.
- EPUB fixed-layout/image-block target enumeration may expose edge cases around transformed images, nested SVG/image resources, and mixed prose/image pages.
- Whole-item OCR batch can be expensive; queue priority, cancellation, user quotas, and progress recovery are required before broad rollout.
- Future screenshot OCR has stricter privacy risk because captures may contain non-content data.

## Verification Plan

- Model spike with PP-OCR, PP-OCR word boxes, PaddleOCR-VL output, visual box overlay on original images, latency/memory measurements, and baseline comparison.
- Backend unit tests for OCR schema validation, provider normalization, cache key construction, target bounds, safe fingerprint digest, access checks, and cache invalidation by engine signature/version.
- Backend normalization fixture tests for PaddleOCR-style JSON, EasyOCR triples, MMOCR polygons, hOCR-like hierarchy, and ALTO/PAGE-like hierarchy.
- Backend unit tests for confidence normalization, bbox conversion (`xyxy`, `xywh`, polygon, relative coordinates), geometry back-projection flags, response truncation, and text hierarchy consistency.
- Backend tests for `ContentOcrTargetResolver` dispatch, unsupported source types, Comic page target bounds, future EPUB unsupported behavior in v1, and future PDF unsupported behavior.
- Phase 2 backend tests for explicit item batch enumeration, cache reuse, per-target status persistence, cancellation, and queue priority for current target over background batch.
- Backend integration tests with a fake OCR provider and fixture comic archive under `tests/integration/` with the `integration` marker.
- Real PaddleOCR worker tests must be marked `external` or `manual`.
- Web unit tests for bbox-to-rendered-coordinate mapping, shortcut guards, and OCR status state transitions.
- Web behavior tests for OCR target above left/right navigation zones, `Escape` priority, `O` shortcut guards, token chooser correction without logging, direct word tap gating by geometry source, and opening `WordInspector` with source metadata.
- Phase 2 Web behavior tests for item batch progress UI.
- Web debug overlay tests or snapshots for reading-order labels, confidence display, clipped/dropped counts, and coordinate-space warnings.
- Mobile unit tests for scroll, fit-width, and fit-page bbox mapping helpers, missing-dimension fallback, and source metadata propagation.
- Mobile unit tests for non-interactive fallback when OCR coordinate metadata is untrusted and for minimum tap-target expansion.
- Mobile RNTL tests for OCR toggle, paged nav-zone conflict, scroll drag cancellation, late scroll-signal cancellation, token chooser correction without logging, dictionary modal invocation, and `onAddToReview` callback safety.
