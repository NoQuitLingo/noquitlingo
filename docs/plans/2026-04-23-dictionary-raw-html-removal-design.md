# Dictionary Raw HTML Removal Design

Date: 2026-04-23
Status: Approved
Owner: Backend

## Context

The current dictionary stack supports two distinct behaviors through the same query path:

- structured dictionary lookup for active product features
- legacy raw HTML return paths intended for direct dictionary HTML rendering or HTML-based post-processing

Current active product usage is now overwhelmingly structured:

- web and mobile `WordInspector` flows call structured `collins` and `ldoce` endpoints
- negotiation example flows use structured `WordExampleSet` output derived from parsed dictionary entries
- AUI and agent lookup flows consume structured definitions and examples

The remaining raw HTML behavior is now mostly residual:

- `POST /api/dictionary/lookup` still requests `include_raw_html=True` and returns HTML fragments
- `context_service.extract_from_dictionary()` requests raw HTML only to re-extract example sentences from HTML
- `DictionaryModal` / `DictionaryContext` / `DangerousHtml` still exist in the web app, but there is no active caller opening that modal
- `/api/inspect` still shapes a `raw_results` field, even though the frontend does not use that response body for rendering

At the same time, common-word dictionary latency is too high for large entries, especially in LDOCE. Investigation shows the main cost is not the SQLite lookup itself. The dominant cost is downstream processing:

- HTML rewriting through `process_dictionary_html(...)`
- large BeautifulSoup parsing passes for structured extraction
- duplicated cache branches caused by `include_raw_html`

Measured behavior during investigation:

- external raw HTML lookup service returns common Collins entries in about 1 to 2 ms and large LDOCE entries in about 7 to 18 ms
- current structured pipeline spends tens of ms on Collins post-processing and parsing, and multiple seconds on large LDOCE entries such as `on`

The desired end state is:

- remove raw HTML from the public dictionary query contract
- remove remaining product/business dependencies on raw HTML
- make structured lookup the only supported dictionary query shape
- reduce common-word latency by removing unnecessary HTML rewrite work from structured lookups

## Goals

- Remove `raw_html` and `include_raw_html` from the dictionary query contract and implementations.
- Remove product and service usage that still depends on raw HTML.
- Delete dead or effectively dead web HTML-rendering dictionary code.
- Keep active structured dictionary features working across web, mobile, AUI, negotiation, and agent flows.
- Improve structured dictionary lookup latency by avoiding HTML rewrite work that is only needed for direct HTML rendering.

## Non-Goals

- Do not redesign Collins or LDOCE schema shapes beyond removing raw HTML support.
- Do not replace the current structured parser architecture with the external project.
- Do not redesign dictionary resource serving for static assets used by dictionary resources.
- Do not introduce a new abstraction layer unless needed to separate raw source lookup from structured parsing.
- Do not expand this pass into unrelated dictionary UX redesign work.

## Options Considered

### Option 1: Keep raw HTML contract, optimize only the parser path

Pros:

- smallest API change
- lower migration surface

Cons:

- leaves dead or misleading contract surface in place
- preserves duplicated cache branches and extra code paths
- conflicts with the approved requirement to remove raw HTML usage

### Option 2: Remove raw HTML contract and narrow the stack to structured lookup only

Pros:

- aligns with current real product usage
- simplifies contracts, routers, tests, and cache behavior
- allows direct structured performance improvements without preserving legacy branches
- removes dead frontend code and unused compatibility surface

Cons:

- requires coordinated backend, frontend, and test updates
- breaks any unapproved hidden consumer of the old raw HTML path

### Option 3: Keep a private raw HTML path while removing public raw HTML fields

Pros:

- would allow internal HTML-based extraction code to survive temporarily
- somewhat smaller service-layer refactor than full removal

Cons:

- still keeps two mental models alive
- delays the cleanup of HTML-based extraction logic
- lower clarity than a full structured-only stack

## Recommendation

Choose Option 2.

The repository has already shifted product usage to structured dictionary results. The remaining raw HTML behavior is legacy scaffolding with little or no active product value. The cleanest path is to remove raw HTML from the contract entirely and update the few remaining internal callers to consume structured results directly.

This also creates the simplest path for performance work:

- structured lookups should fetch raw source content
- structured parsers should parse the source content directly
- browser-oriented HTML rewriting should no longer be part of the structured query path

## Proposed Scope

### 1. Remove raw HTML from dictionary contracts

Update the shared dictionary schemas and query contract so that:

- `CollinsWord` no longer exposes `raw_html`
- `LDOCEWord` no longer exposes `raw_html`
- `DictionaryQueryService` no longer accepts `include_raw_html`

This change should propagate through:

- shared runtime query service
- remote query client
- standalone dictionary microservice routes
- app router endpoints
- generated API schema output once types are regenerated if needed

### 2. Remove raw HTML adapter surfaces

Delete or narrow the remaining router behavior that exists only to carry raw HTML:

- remove `POST /api/dictionary/lookup`
- remove `raw_results` from `/api/inspect`
- stop shaping any response around dictionary HTML fragments

`/api/inspect` should remain a logging and structured lookup endpoint only.

### 3. Replace internal raw HTML consumers with structured extraction

`context_service.extract_from_dictionary()` currently requests raw HTML and then re-parses it for examples. This should be replaced with direct structured extraction from:

- `collins.entry.senses[*].examples`
- `collins.entry.senses[*].note_examples`
- `ldoce.entries[*].senses[*].examples`
- optionally selected LDOCE extra example sources if they are already represented in the structured schema and still useful for this feature

Deduplication and existing result limits should remain stable at the service level.

### 4. Delete dead web HTML-rendering dictionary UI

Remove the effectively unused web raw HTML path:

- `DictionaryModal`
- `DictionaryContext`
- `DangerousHtml`
- any client helper used only by `POST /api/dictionary/lookup`

Because there is no active `openDictionary()` call path in the web app, this is cleanup rather than product behavior removal.

### 5. Optimize structured lookup by removing browser rewrite work

Structured lookup should no longer call `process_dictionary_html(...)` before parsing.

Instead:

- backend lookup should obtain the source definition content from SQLite
- link-following logic may still resolve source redirects like `@@@LINK=`
- structured parsers should receive the raw source HTML directly

`process_dictionary_html(...)` should stay only where browser-renderable HTML is still truly needed. If no active product path needs it after this cleanup, it should be removed from the structured runtime path entirely and left only in resource-serving or deleted if unused.

### 6. Simplify cache behavior

Removing `include_raw_html` removes one axis of cache fragmentation.

After this pass:

- query cache keys should be based on source and normalized word only
- parser caches should not branch on `include_raw_html`
- repeated structured lookups for the same word should reuse the same cached result shape

This should reduce duplicate work for frequent words and common repeated lookups.

## Architecture After This Pass

After the change, the dictionary pipeline should be:

- SQLite backend returns source definition content for a requested source and word
- shared runtime query service performs source lookup, link following, and structured parsing
- app backend and standalone dictionary service both expose structured results only
- active product features consume structured definitions, senses, examples, and metadata only

No public dictionary query surface should depend on raw HTML.

## Risks And Mitigations

### Risk 1: Hidden consumer still expects `POST /api/dictionary/lookup`

Mitigation:

- verify current web and mobile code paths before removal
- remove only after confirming there are no active callsites beyond the dead modal chain
- update tests to make the removal explicit instead of silently leaving dead compatibility code

### Risk 2: Context extraction behavior changes when moving off HTML parsing

Mitigation:

- preserve existing deduplication and result count limits
- compare extracted examples in targeted tests for representative words
- keep extraction rules intentionally simple and structure-driven

### Risk 3: Parser assumptions depend on rewritten HTML

Mitigation:

- verify representative Collins and LDOCE words against raw source HTML
- add targeted tests for common large entries and redirect entries
- keep resource URL rewriting out of the structured path unless a concrete parser dependency is discovered

## Testing Strategy

Testing should focus on contract cleanup plus the new structured-only path:

- shared runtime unit tests for lookup and caching without `include_raw_html`
- router tests updated to the new dictionary endpoint surface
- microservice route tests updated to the new contract
- context service tests for structured example extraction
- targeted regression tests for common large words and redirect entries
- web tests or search-based verification that dead modal chain files and callsites are removed cleanly

## Success Criteria

This work is successful when:

- there is no remaining product or service dependency on dictionary `raw_html`
- `raw_html` and `include_raw_html` are removed from shared schemas, service contracts, and router surfaces
- `POST /api/dictionary/lookup` is removed
- `context_service` extracts examples from structured dictionary results instead of HTML
- dead HTML-rendering dictionary UI is removed from the web app
- structured lookup no longer performs browser-oriented HTML rewrite work before parsing
- common-word structured lookup latency improves measurably for large entries
