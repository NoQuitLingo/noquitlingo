# LumoraLingo: linked local dictionaries — final implementation plan

**Status:** P0 and P1–P4 implementation are committed; bounded Windows/physical-Android continuation gates pass, but **P5 release acceptance is incomplete**. Android, iOS 18.4+ native builds, and non-MAS Desktop are now enabled by default by explicit product decision; catalogs remain `qualified: false`. See [P0 evidence](2026-10-08-linked-local-dictionaries-p0.md), [Mac continuation](2026-10-09-linked-local-dictionaries-continuation.md), and [Windows P5 evidence and remaining blockers](2026-10-09-linked-local-dictionaries-windows-p5.md).

**Current presentation direction:** the [simplified viewer plan](linked-dictionary-compatibility-runtime.md)
supersedes the static-only presentation and strict Android offline-runtime assumptions
below. Android uses an ordinary WebView with publisher HTML/CSS/JS and app-theme
defaults; Desktop keeps its gated host. Explicit resource permissions and read-only
originals remain. Android does **not** promise absolute zero network traffic.
The unreleased app replaces superseded Android presentation code directly, without
a legacy renderer branch. Default availability is separate from the still-incomplete
release acceptance. Historical disabled-default statements below are superseded by
this decision; explicit opt-outs and platform/engine admission remain.

**Current target:** Desktop, Android, and iOS 18.4+. The new
[iOS adapter](../../apps/mobile/modules/local-dictionaries/README.md) supersedes
this plan's historical exclusion of iOS below. Simulator/build evidence is not
physical-iPhone/File-Provider qualification.

**Repository baseline:** `dev` at `d19c34bfc4b247968222a8abb227674576700a6c`, rechecked for this plan. Rebase and recheck the listed integration points before implementation. [R1]

**Suggested repository destination:** `docs/plans/linked-local-dictionaries.md`.

## 1. Final decision and scope

Let users **link a dictionary directory**. Discover MDX/MDD dictionaries beneath that directory and read the original files in place. Prepare only the metadata/indexes necessary for lookup. Decompress entry/resource blocks on demand. Display results in the existing click-to-lookup popup.

This plan supersedes the earlier proposals to copy every Android dictionary or convert every MDX/MDD into a complete SQLite artifact. It does not remove the existing V2 compiler or change the existing online dictionary service.

| Decision                   | Final requirement                                                                                                                                    |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| File ownership             | Originals remain in the user-selected directory and are opened read-only.                                                                            |
| Full-file copying          | None in this milestone, including no silent fallback for unsupported Android providers.                                                              |
| Preparation                | Parse container headers and necessary key/block metadata; optionally persist a source-bound key index.                                               |
| Full extraction/conversion | Do not extract the entire MDD or rewrite all definitions into another database.                                                                      |
| Runtime content            | MDX/MDD originals remain required. An index is not a replacement for them.                                                                           |
| Client storage             | Persist registrations, settings and optional indexes; use bounded derived caches.                                                                    |
| Content representation     | MDX HTML/text stays a document. Do not invent V2 senses or examples.                                                                                 |
| Display                    | Existing popup shell and source tabs; V2 uses existing UI, MDict uses a themed, restricted HTML body.                                                |
| Server involvement         | No uploads, server folder scanning, import APIs, or server requests for a device dictionary.                                                         |
| Platform scope             | Desktop and Android. Browser-only folder import and iOS folder linking are not part of this release.                                                 |
| Refresh                    | Scan on linking and explicit Refresh. Restore the catalog at startup and check availability; no mandatory full startup rescan or continuous watcher. |

“Direct reading” still involves parsing the shared MDX/MDD container and decompressing requested blocks. It does **not** mean writing a semantic parser for every dictionary’s HTML. A file-backed reader with lazy key/record access is a real implementation approach; `mdictlib` documents such an interface, including an optional persistent key index. The completed P0 now pins `mdictlib 0.2.8` behind the bounded wrapper documented in [P0 evidence](2026-10-08-linked-local-dictionaries-p0.md); this is not universal format/provider approval. [E4]

**Out of scope:** new dictionary formats, full-text definition search, universal HTML-to-V2 conversion, cloud dictionary synchronization, copy/import modes, arbitrary user scripts, and redesigning standalone/signed V2 `.db` distribution. Preserve existing V2 behavior.

## 2. Current code and the integration changes it needs

The reviewed code provides useful boundaries, but not a completed direct-reader feature:

| Existing code                                                               | Observation                                                                                                         | Planned treatment                                                                                           |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `packages/shared/src/utils/dictionaryLookupReader.ts`                       | Defines source listing, lookup and lifecycle subscriptions; integrates existing cache/localData behavior. [R3]      | Introduce a device reader and explicit composition with the unchanged remote reader.                        |
| `packages/shared/src/utils/dictionaryLookupModel.ts`                        | A source result currently counts as found only when it maps to a structured display entry. [R4]                     | Add a typed document representation; distinguish a miss from an unavailable source or failed document read. |
| `packages/shared/src/utils/dictionarySourceSelection.ts`                    | Entry-only readiness/default selection and fallback behavior. [R5]                                                  | Add device-source eligibility and preserve explicit user selection, including an empty selection.           |
| `packages/shared/src/hooks/useWordExplainer.ts`                             | Accepts an injected reader; `normalizeLookupInput` lowercases text. [R6]                                            | Preserve the original-case dictionary query separately from normalized learning/AI identities.              |
| `apps/web/src/components/reading/WordInspector.tsx`                         | Builds source tabs from structured entries. [R7]                                                                    | Render a typed structured or HTML body in the existing popup.                                               |
| `apps/mobile/src/components/DictionaryModal.tsx` and `useDictionaryTabs.ts` | Existing native popup and bounded retained-tab behavior. [R8][R9]                                                   | Keep the shell; mount only one active HTML WebView rather than retaining several hidden WebViews.           |
| `apps/web/src/components/Dictionary/DangerousHtml.tsx`                      | Direct HTML interpolation and permissive sandbox flags; not a ready-made security boundary. [R10]                   | Add a dictionary-specific hardened viewer. Do not reuse this component unchanged.                           |
| `apps/desktop/src/main/fileSystemIpc.ts`                                    | Already has a trusted-sender directory picker and generic file operations, including a whole-file size guard. [R11] | Reuse picker/security patterns, not a whole-file read API for large dictionaries.                           |
| Python `importers/mdict.py` and dictionary runtime playbook                 | Existing build pipeline is for compiled artifacts. [R12][R14]                                                       | Leave it and the server artifact-first contract intact. It is not the direct client reader.                 |
| Mobile package dependencies                                                 | Existing filesystem/native storage and WebView facilities. [R13]                                                    | Reuse applicable facilities; do not add expo-sqlite just for this feature.                                  |

The existing structured response cache deliberately excludes raw HTML. Keep that boundary; device documents need their own explicitly bounded presentation cache rather than being forced through the structured projection. [R15]

### Architecture

```mermaid
flowchart TD
    A["User links a dictionary folder"] --> B["Platform folder access"]
    B --> C["Scan and pair MDX, MDD and companions"]
    C --> D["Local catalog and optional key indexes"]
    D --> E["Device dictionary reader"]
    E --> F["Original files: read required blocks only"]
    F --> G["HTML or text plus scoped resources"]
    G --> H["Sanitize and apply LumoraLingo theme"]
    H --> I["Existing click-to-lookup popup"]
    J["Existing structured V2 reader"] --> K["Existing structured renderer"]
    K --> I
```

The online source path stays separate. Its availability, authentication and cache leases must not determine whether linked files are readable.

## 3. Folder linking, discovery and registration

### User experience

Add **Settings → Dictionaries → On this device** with **Link dictionary folder**. After selection, display discovered dictionaries, pairing warnings, and their availability. Users choose which sources to enable. Keep folder management outside the lookup popup; the popup may link to these settings.

Provide Refresh, Enable/Disable, Priority, Reconnect folder, Rebuild index, and Remove from app. Show dictionary display name, linked folder label, content size when known, and separate index/cache size. Explain that linked files must remain available and are not copied.

A folder may contain multiple dictionaries and nested folders. Multiple linked roots may be supported by the same small catalog; no generalized content-import framework is needed.

### Discovery procedure

1. Obtain a scoped, read-only folder grant using the platform picker.
2. Enumerate children off the UI thread. Batch directory reads and support cancellation. Bound traversal depth and item count with named, tested limits.
3. Identify `.mdx` files by extension, then validate headers rather than trusting the filename. An orphan `.mdd` is a resource archive, not a standalone headword source.
4. Pair each MDX with same-stem MDD archives and recognized numbered parts, using natural numeric order. Include supported adjacent resources and relative resource directories.
5. Resolve ambiguity explicitly. Do not attach every MDD in a folder to every MDX. Report ambiguous pairing and allow a small source-specific mapping override in the local catalog.
6. Register metadata first. Prepare only enabled sources for lookup; lazily open others when enabled. Give each dictionary an opaque installation ID independent of its title.
7. Activate each source independently when its access and format checks pass. One bad dictionary must not invalidate all healthy sources.

**Resource root:** assign each dictionary a bounded companion-resource root, normally its containing directory. Shared resources outside it require an explicit permitted mapping; folder access is not permission for HTML to request arbitrary files beneath that folder.

**Symlinks and duplicates:** do not follow desktop symlinks/junctions outside the selected root or recurse through link cycles. Reconcile overlapping folder registrations using native file identity/document IDs where available. Identical names alone do not prove two dictionaries are the same.

**Partial scans:** distinguish an empty result from an interrupted/limited/failed enumeration. Only mark an old source missing when its relevant subtree was successfully enumerated and the file was absent. Never delete registrations merely because a scan was incomplete.

### Operation and source states

Use one operation lifecycle: `scanning → checking → preparing → complete`, plus `cancelled` and `failed`. A failed refresh retains the previous catalog where still usable.

Keep source availability separate from operation progress and from the user’s enabled setting:

- `ready`: content can be queried.
- `preparing`: required lookup metadata is not ready yet.
- `missing`: expected files are absent.
- `permission-required`: location access must be restored.
- `unsupported`: format, encoding, provider or required access is unsupported.
- `error`: a bounded read/validation failure occurred.

Optional missing media should produce a resource warning, not erase usable MDX text. Report incomplete MDD sets; never claim complete media availability when parts are missing.

## 4. Platform access: no-copy is an invariant

### Desktop

Reuse the existing Electron directory-picker pattern. Registration must come from an actual user-selected/granted root, not an arbitrary path supplied by HTML or a renderer message. Store the locator in the host’s local catalog; expose only folder/installation IDs and safe display labels to ordinary UI code. [R11][E3]

Open dictionaries read-only in a dedicated worker/helper, outside the renderer and Electron main event loop. All lookups use native random-access reads. Canonicalize/check containment for companion files at open time as well as discovery time. Reject network-only or unavailable locations when offline availability cannot be provided; clearly state that removable or externally managed storage must remain available.

For a future Mac App Store sandbox build, persisted security-scoped bookmarks and their access lifecycle are required integration work. Electron exposes bookmark support for MAS builds; a saved pathname alone is not that mechanism. Validate the distribution targets actually shipped by the project. [E3]

### Android

Implement directory access in a local Expo/native module using `ACTION_OPEN_DOCUMENT_TREE`, not a file-picker flow that copies selected content into cache. Android supports a directory-tree grant and persisted URI access, with restrictions on certain roots and protected directories. [E1]

Retain **only the offered read grant** using `takePersistableUriPermission`; do not request write or all-files access. Store the tree URI and stable child document identifiers. Enumerate with `DocumentsContract`/`ContentResolver` in native code rather than converting URIs into guessed filesystem paths.

For every required MDX/MDD, open with mode `r`, test positional/seekable access, and establish a reliable length. Read-only descriptors may be pipes or sockets, so a valid URI is not enough. Do not reopen as `rw` just to obtain seeking. Reject a non-seekable source with actionable copy. [E2]

For the first release, validate local-storage providers, beginning with Android’s system external-storage documents provider. Do not mark arbitrary cloud providers offline-capable merely because they return a seekable descriptor. A provider may download or stage content internally; no-copy/offline tests must use real local files and must distinguish app behavior from provider behavior.

Keep file-descriptor ownership explicit across Kotlin/JNI: define which side closes each descriptor, duplicate only when ownership transfer requires it, and use positional reads or serialize seek/read access. Duplicating a handle is not a reason to assume independent seek offsets.

On revoked access, removed storage, or document replacement, stop affected reads, invalidate presentation handles, and offer Reconnect. On unlink, release a persisted grant only when no remaining registration needs it.

**There is no automatic copy fallback.** For unsupported access, say: “This location does not support direct dictionary access. Choose a folder containing local files.”

## 5. Direct-reader core and dependency gate

### Chosen boundary

Use a file-backed MDict engine behind a narrow native interface. The preferred implementation direction is a shared Rust core hosted by a desktop worker and an Android Expo module/JNI binding, so container decoding is not independently reimplemented in TypeScript, Kotlin and Python.

P0 evaluated and pinned `mdictlib 0.2.8` because its model matches lazy file-backed reading, duplicate-aware lookup and optional key indexing. The bounded native wrapper, Android descriptor ownership, selected real-corpus access and technical dependency review are now recorded in [P0 evidence](2026-10-08-linked-local-dictionaries-p0.md). **Production Expo/Electron packaging, persistent-index qualification, arbitrary providers/formats and shipping legal clearance remain unverified.** Preserve the documented patch and rejection limits; the standalone harness is not the completed feature. [E4]

The architecture does not depend on this particular package. A candidate that requires full-file copying, whole-record materialization at open, unbounded allocations, or only a pathname that cannot be adapted to an Android descriptor fails the gate. Add a narrow descriptor/read-at seam where feasible; do not conceal copying behind a library wrapper.

### Engine responsibilities

The core owns container/header decoding, format/encoding checks, key lookup, block mapping, bounded decompression, entry identity, same-dictionary redirect resolution and MDD resource retrieval. Preserve original HTML and supported header stylesheet substitutions; do not interpret publisher-specific senses/examples.

Use checked 64-bit arithmetic for byte positions, lengths and record boundaries. Keep large offsets native; do not round-trip them through unsafe JavaScript numbers. Validate bounds and decompression output before allocation. Enable supported integrity checks for data actually read; opening metadata alone is not full-file validation.

Preserve exact-case matches and repeated headwords with distinct record identities. Apply header-defined normalization only as a secondary match policy. Return multiple matching records in deterministic order with bounded pagination rather than deduplicating by lowercase text. Resolve redirects with both cycle detection and a hop limit; a corrupt target is not permission to search random files or execute a URL.

Start with the wire versions, compression types and encodings that pass the fixture matrix. Unsupported/protected variants need explicit errors. Do not advertise universal MDX compatibility, guess a different wire grammar after structural failure, or add protection-bypass work to this scope.

### Lazy access and indexes

Initial preparation reads headers and necessary key/block metadata. Some readers inspect many keys; fast registration is not a promise of zero I/O. The defining constraint is **no full definition/resource extraction**.

Use the reader’s in-file lookup structures first. Add its persistent key index when measured search/reopen behavior justifies it, or when it is required by the chosen implementation. Do not build two equivalent indexes. A sidecar index may contain normalized/exact keys, physical record identifiers and block locations, but not a second copy of all definition bodies or MDD payloads.

Persist indexes in app-owned derived storage. Use staging, validation and atomic publication; cancellation never publishes a partial index. If in-file lookup is usable before an optional index finishes, let the source remain ready. Such preparation is app-managed runtime work, not a prerequisite to unrelated app startup.

### Lookup workflow

```mermaid
sequenceDiagram
    actor User
    participant Popup as Click-to-lookup popup
    participant Reader as Device reader
    participant MDX as Linked MDX
    participant MDD as Linked MDD and companions

    User->>Popup: Click a word
    Popup->>Reader: Lookup original-case word
    Reader->>Reader: Resolve keys and record references
    Reader-->>Popup: Found document references or typed status
    Popup->>Reader: Load active dictionary document
    Reader->>MDX: Read required compressed blocks
    MDX-->>Reader: Bytes
    Reader->>Reader: Validate, decompress and decode entry
    Reader-->>Popup: HTML/text with scoped resource references
    Popup->>Popup: Sanitize and theme
    opt Resource needed
        Popup->>Reader: Resolve resource for this presentation
        Reader->>MDD: Read only required blocks or companion file
        MDD-->>Reader: Resource bytes
        Reader-->>Popup: Restricted local resource response
    end
    Popup-->>User: Entry in the existing popup
```

A missing word is not a file-read failure. A found key whose body cannot be decoded produces an entry error, not an empty successful document or silent cloud substitution.

## 6. Local catalog, identity and storage

Use one small local catalog through the existing platform persistence facilities. Do not introduce a server database, cross-device replication or a general-purpose plugin registry. Keep machine paths and Android URIs host-side and out of synced settings/telemetry.

Minimum persisted records:

| Record                   | Fields                                                                                                                                                               |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Folder                   | Opaque `folderId`, host-only locator/grant, display label, last completed scan, access status.                                                                       |
| Dictionary installation  | Opaque `installationId`, `folderId`, MDX identity, ordered MDD identities, companion root/mapping, title, enabled state, order, revision, availability and warnings. |
| Derived index            | Installation ID, observed source identity, engine/index version, prepared-file location, validation state.                                                           |
| Presentation preferences | Per-installation theme mode and optional app-authored compatibility profile.                                                                                         |

Installation identity survives a normal rescan. File replacement changes **revision**, not necessarily installation ID. Reconnecting a moved folder is an explicit reconciliation operation; do not merge sources by title alone.

Keep device installations associated with the local app/OS profile, not with an expiring server token. Explain in settings that linked dictionaries are available to accounts using that local app profile. Learning records remain account-owned. Account switching clears active popup sessions and learning state but does not unlink folders; account removal must not delete originals.

Suggested conceptual layout (resolve platform paths through existing facilities):

```text
User-selected location/             # LumoraLingo never writes here
  Example/
    example.mdx
    example.mdd
    example.css
    images/...

App-owned local dictionary area/
  catalog                          # Persistent registration/settings
  indexes/<installation>/<version> # Rebuildable metadata/key indexes
  staging/                         # Temporary index builds only
  presentation-cache/              # Optional bounded per-entry/resource data
```

Do not place active registrations only in an evictable cache. Conversely, derived indexes can be rebuilt if removed. Restrict file permissions and exclude machine locators/content caches from product cloud backup/sync where the app controls that behavior.

**Storage promise:** linking creates no full MDX/MDD copy. It can create metadata, an index and bounded derived data. An individual audio/image may need temporary materialization for a platform player; that is permitted only on demand, within cache limits, and must not become extraction of the whole archive.

## 7. Source replacement and cache correctness

Linked files are mutable external inputs, not immutable signed artifacts.

Use a cheap observed identity for normal reopening: native file/document identity, size, available modification/version metadata, and bounded fingerprints of relevant header/index regions. Include all paired MDDs and permitted companion-resource revisions in the presentation generation. Document exactly what the selected engine’s persistent index binds to.

Do not synchronously hash a multi-gigabyte MDD merely to show the source list. Full verification may be an explicit maintenance action, not a hidden first-import requirement. Cheap fingerprints are **not** cryptographic proof that every content byte is unchanged; same-size, same-metadata changes outside sampled regions can escape them. Avoid claiming perfect replacement detection without a full read.

Mitigations: check source identity before opening/cached reuse, validate block boundaries and supported checksums when reading, compare source metadata after index construction, and discard results when a detected revision changes mid-request. Provide Refresh/Rebuild index for deliberate replacements. Read-only handles do not prevent another program from changing the file.

On detected replacement:

1. Increment the installation’s generation and invalidate the old presentation URLs.
2. Cancel or retire its active work; no old in-flight completion may repopulate a new-generation cache.
3. Close stale readers and validate/reopen the source.
4. Reuse or rebuild indexes only against the new observed identity.
5. Preserve user order/enabled preference; report source-specific failure without wiping other dictionaries.

Cache keys must include installation ID, revision/generation and exact query or record ID. Prepared HTML also includes sanitizer/profile version; do not persist generated platform URLs as durable content references. Theme changes update presentation without rereading or reindexing the dictionary.

Bound open readers/file descriptors and decompressed-block caches. Begin with conservative explicit cache budgets, for example 32 MiB aggregate decoded-block cache on Android and 64 MiB on desktop; these are initial design budgets, **not measured total process-memory claims**. Separately cap parser metadata/allocations, record size, resource reads, pending work and disk cache. P0 must establish and commit finite limits from fixtures; oversized data fails explicitly rather than silently truncating entries or raising limits automatically.

## 8. Shared contracts and routing

### Contract shape

Add client-only types under `packages/shared/src/localDictionaries/`. Keep the existing server OpenAPI and V2 entry schema unchanged. The following is a design sketch; implementation should reuse existing types where appropriate:

```ts
type DictionarySourceRef =
  | { origin: "device"; installationId: string }
  | { origin: "remote"; backendScope: string; sourceId: string };

type DictionaryBody =
  | { kind: "structured"; entries: DictionaryDisplayEntry[] }
  | {
      kind: "html";
      documents: Array<{
        documentId: string; // Opaque, installation/revision-bound record ID
        headword: string;
      }>;
      nextCursor?: string;
    };

type SourceLookupResult =
  | {
      source: DictionarySourceRef;
      status: "found";
      revision: string;
      body: DictionaryBody;
    }
  | { source: DictionarySourceRef; status: "not-found" }
  | {
      source: DictionarySourceRef;
      status: "unavailable" | "error";
      code: LocalDictionaryErrorCode;
    };
```

A device result can report matching record references before decompressing its body. Load the active tab’s document on demand; paginate duplicates. Render body-load errors within that source tab. Existing structured results can continue arriving preloaded.

Expose small typed operations such as `linkFolder`, `refreshFolder`, `listSources`, `setEnabled`, `setOrder`, `lookup`, `loadDocument`, `rebuildIndex` and `unlinkFolder`. `loadDocument` returns decoded HTML/text plus internal logical resource information. The trusted resource host owns binary resource access; do not expose arbitrary `readFile(path)` to the viewer.

UI calls carry opaque IDs, bounded text and cancellation/request IDs. Validate all native/IPC payloads. Reject unexpected fields and unknown IDs. No generic SQL, shell command, filesystem-path or network-fetch operations belong in the bridge.

### Compose readers without coupling their failure modes

Extend the current reader injection/factory rather than adding filesystem logic to every reading/podcast screen. [R3][R6]

The device catalog supplies local sources independently. Existing online sources keep using the current API/cache reader. Resolve a typed source reference before dispatch; never submit a device ID to a server route expecting its source-ID syntax. Do not reuse a server `kind=local` label to mean “on this device.”

Publish local results as soon as ready, even if a remote source is slow, unauthorized or unavailable. Keep pending/error status per source. Remote source-list failure must not make the entire composed catalog unavailable; remote expiry must not expire device results. App-profile/account switches should retire the visible session cleanly without erasing device installations.

Keep explicit selection distinct from unset defaults. Disabling every local source, a source becoming unavailable, or the last local miss must not invoke default-online-source fallback. Update current fallback logic at the composition/selection boundary rather than weakening server source validation. [R5]

### Original-case lookup

Preserve the selected surface text and pass it to the device reader. Apply only documented trimming/whitespace policy before exact lookup. The existing lowercased normalization may remain for learning IDs, AI requests or other preexisting behavior; introduce a separate dictionary query field rather than changing all vocabulary identity rules. Add `US/us`, `A/a` and duplicate-headword tests through the actual popup action. [R6]

### Offline and privacy behavior

A linked source never calls the dictionary API or sends its files/entries to the backend. Existing online dictionaries can be queried only when explicitly enabled under the user’s chosen lookup policy.

Provide a local-only lookup policy that also suppresses automatic network side effects triggered by that lookup session: AI prefetch, cloud TTS, history/usages fetch and lookup logging. Existing online features may be invoked deliberately under their own controls; they are not a hidden fallback. Do not upload local definitions, paths or resource bytes to enrich AI prompts.

An expired remote session must not block opening the local dictionary settings or the local reader. Audit route/modal gating so offline access works in the intended existing local/offline app state without redesigning authentication. Local imported sources are not anonymous remote entitlements.

## 9. Themed HTML and local resource hosting

The following describes the existing static-only implementation baseline. The
approved replacement policy and its mandatory confinement/compatibility gates are
in [Linked dictionary compatibility runtime](linked-dictionary-compatibility-runtime.md).
Do not extend this baseline with additional publisher-specific DOM conversions,
and do not relax its script restrictions before the replacement host is qualified.

### Presentation pipeline

`decoded entry → inert HTML/CSS parsing → removal of active content → scoped link/resource rewriting → safe document serialization → app-authored theme/bridge → restricted viewer`.

Use maintained HTML and CSS parsers/sanitization mechanisms, not regular expressions as the security boundary. DOM-dependent sanitizers are not automatically usable in the React Native JS runtime. Select and test a compatible shared preparation implementation in P0/P1; no unsafe raw DOM insertion may occur while preparing content.

Do not load every dictionary body merely because it appears in the source list. Perform document preparation lazily, cache it by revision and sanitizer version, and never persist a trusted-looking “already sanitized” flag that survives policy changes unchecked.

### Theme policy

Preserve useful HTML structure and permitted source CSS. Inject **resolved** token values inside the document; outer app CSS variables do not automatically populate an embedded document. Use the project’s generated token outputs and existing mobile theme resolver; do not hand-edit generated tokens. [R2]

Default to themed background, base text/link colors, base typography, line height, spacing and border treatment. Scale images to the viewport and make wide tables usable. Preserve semantic color distinctions and icon/phonetic fonts when possible; never force every element to one font with a universal override.

Offer two source preferences using the same renderer and security policy: **App theme** (default) and **Preserve dictionary colors**. Small app-authored CSS compatibility profiles may fix particular layouts. No user JavaScript, online style fetching or universal semantic parser is required.

Clearly surface compatibility limitations when scripts were removed or assets are missing. Layout fidelity is best effort; do not claim pixel-identical reproduction of all dictionaries.

### Resource resolution

All references resolve within an installation and revision: image/audio/font paths, stylesheet URLs, CSS `url()`/`@import`, `srcset`, entry links and supported MDict-specific schemes.

Normalize MDD separators and archive-root prefixes as **logical dictionary paths**, not machine paths. Resolve relative references against the original document/stylesheet directory; bounded `../` resolution is allowed only when the canonical result remains in the permitted dictionary resource scope. Reject escape attempts, NULs, machine-drive paths and unexpected schemes. Preserve path case; permit fallback only when unique and covered by tests.

Use a deterministic resource precedence, such as an explicitly configured companion resource followed by naturally ordered matching MDD parts. Report collisions; do not quietly return a resource from an unrelated dictionary. Bound stylesheet import depth, cycles and total bytes.

Map external links to an inert action. Opening a confirmed HTTP(S) link in the system browser is separate from embedded resource loading; do not pass arbitrary schemes to Electron shell/native URL launchers. Cross-entry links call the existing lookup action with a source preference, staying in the same popup. Fragment-only links scroll within the current entry.

### Desktop host

Serve permitted presentation assets through a dedicated Electron protocol handler, not raw `file://` paths or the general app asset endpoint. Electron supports custom protocol handlers; the new host must enforce installation/revision/session scope and return data from the direct reader. [E7]

Use an opaque presentation ID with a per-session capability, expiring on popup close, source change, unlink or account/profile transition. This is a narrow authorization handle, not a persisted signed URL or app access token.

The iframe has no app preload/Node access. Omit same-origin, popup, form and top-navigation permissions. If a bridge requires scripts, allow only app-authored script bytes through a restrictive CSP hash; source scripts and handlers remain removed. Keep Chromium security enabled and validate trusted top-level IPC senders. Isolation is layered; a worker process alone is not an OS sandbox. [E6]

### Android host

Use a dictionary-specific WebView host with native request interception and a `WebViewAssetLoader` custom path handler, embedded in the existing React Native modal. This is native integration, not just a WebView URL prop. The local Expo module can own the host; avoid forking all app WebViews. [E5]

Use the reserved local asset origin with presentation-scoped paths. Return a local blocked/error response for **every unrecognized request** instead of returning null and allowing internet fallback. Do not allow arbitrary `file:`, `content:`, `intent:` or network navigation. Disable file/universal file access, mixed content, downloads and unnecessary WebView storage/permissions. Do not pass app auth cookies/tokens to this viewer. [E5][E8]

Small app-authored bridge behavior may handle theme changes, internal links and view events. Dictionary scripts remain disabled by sanitization and CSP; setting JavaScript enabled for the bridge must never be described as allowing dictionary JavaScript. Validate message types, lengths and presentation identity. DOM IDs/names from the dictionary must not clobber trusted wrapper/bridge elements.

Suggested policy shape is `default-src 'none'`, an allowlist for the local presentation asset origin, a hash for the packaged bridge, `connect-src 'none'`, `object-src 'none'`, `frame-src 'none'`, `base-uri 'none'` and `form-action 'none'`. Generate exact policy values for the host, rather than copy a wildcard template.

CSS must be filtered/re-written as well as HTML: remote `@import`, URLs, fonts and CSS-based network requests are not made safe by removing `<script>` alone. DangerousHtml’s existing policy is not sufficient for this feature. [R10]

## 10. Popup behavior and performance

Integrate desktop through `WordInspector.tsx` and Android through `DictionaryModal.tsx`. Keep existing header, source tabs, lookup callbacks, close behavior and V2 renderer. Do not route users to a second dictionary application or a new top-level dictionary screen just to read a definition. [R7][R8]

Source tabs render a discriminated body instead of checking `entries.length`. Include found HTML sources and clear per-source loading/unavailable/error presentation. Preserve the active source when valid; do not select a remote tab merely because local content is still loading.

Mount one active HTML viewer. Native structured tab retention may remain bounded as today, but hidden retained HTML tabs must not keep multiple WebViews, playing audio or native handles alive. Store minimal scroll state keyed to installation/revision/entry and release the viewer when inactive. [R9]

Give the HTML tab a bounded viewport and one vertical scroll owner. Do not place an unbounded auto-height WebView within a scrolling modal. Verify gestures, keyboard, back button, Escape/focus behavior and long entries against the current popup. Theme changes should update the viewer without rereading the dictionary or resetting scroll.

For multiple entries under one headword, provide an ordered, bounded list within the same source tab. Do not merge their semantic content. Link clicks must preserve source provenance while keeping the original reading context under the existing lookup-session rules.

On-demand pronunciation plays only the validated local resource. Missing audio does not trigger cloud TTS. Use memory/native resource streams where supported; a bounded temporary individual-resource file is acceptable only where the player requires it. Stop and release audio on source/session removal. Native pronunciation actions must not depend on dictionary JavaScript.

## 11. File-level implementation map

Paths marked **new** are proposed, not claims that these files already exist. Follow repository naming and local module conventions if their exact locations change.

| Area                      | Files/directories                                                                                                         | Work                                                                                                                                   |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Shared domain — new       | `packages/shared/src/localDictionaries/{types,catalog,selection,reader,errors}.ts`                                        | Typed references/results, local source policy, adapter interface and controlled errors.                                                |
| Shared presentation — new | `packages/shared/src/localDictionaries/presentation/`                                                                     | Inert document preparation, CSS/link policy, theme mapping, bridge protocol and tests. Keep platform binary access outside this code.  |
| Existing lookup           | `dictionaryLookupReader.ts`, `dictionaryLookupModel.ts`, `dictionarySourceSelection.ts`, `useWordExplainer.ts`            | Compose readers, original-case input, progressive results, typed HTML body and source-scoped invalidation.                             |
| Native core — new         | `packages/native/mdict-reader/`                                                                                           | Thin reader wrapper, limits, lookup/redirect/resource tests and platform bindings. Do not create a general dictionary plugin platform. |
| Desktop host — new        | `apps/desktop/src/main/localDictionaries/`                                                                                | Folder grants/catalog, worker lifecycle, scoped reader operations and presentation protocol.                                           |
| Desktop IPC wiring        | `apps/desktop/src/main/index.ts`, `fileSystemIpc.ts`, `apps/desktop/src/shared/ipc.ts`, `apps/desktop/src/preload/`       | Reuse picker/sender validation; expose only narrow typed operations. Recheck exact preload files before editing.                       |
| Desktop/web UI            | `apps/web/src/components/reading/WordInspector.tsx`; new `apps/web/src/components/Dictionary/DictionaryHtmlView.tsx`      | Local HTML branch in Electron. Browser build remains functional without desktop native capability.                                     |
| Android module — new      | `apps/mobile/modules/local-dictionaries/`                                                                                 | SAF permissions/enumeration, read-only descriptor access, native reader binding and restricted WebView resource host.                  |
| Android UI/runtime        | `apps/mobile/src/components/DictionaryModal.tsx`, `useDictionaryTabs.ts`; new device-reader adapter and HTML view wrapper | Inject local reader, one HTML viewer, source-specific states and themed display.                                                       |
| Settings/localization     | Existing dictionary settings surfaces and dictionary locale catalogs                                                      | On-this-device folder management and controlled localized recovery actions. Locate current owners before editing.                      |
| Documentation/tests       | This plan; dictionary runtime playbook; current client/offline testing guidance                                           | Clarify direct client reading vs server artifact runtime. Add focused fixtures and E2E coverage.                                       |

No new FastAPI routes, server schema migrations or generated OpenAPI changes are expected. Do not alter the Python compiler or server runtime policy to make device sources work. Document the separate client path so future agents do not mistakenly restore mandatory conversion.

## 12. Delivery sequence and exit criteria

### P0 — prove the risky boundary before broad UI work

Build a small direct-reader spike on the currently supported desktop targets and a physical Android device. Android must use a persisted tree grant and real seekable `content://` access, not only a temporary pathname.

Prove header/key preparation, exact lookup, an MDD image, local audio, a companion stylesheet and repeat lookup. Test a non-seekable/unsupported provider. Instrument file I/O and writes: opening/indexing must not expand every record/resource or create a full-file copy. Reboot the Android device and query an unseen word offline.

Evaluate engine dependency/license/transitive codecs, corrupted-file behavior, bounded memory, descriptor ownership and cancellation. Pin the chosen implementation and record its actual supported wire/encoding matrix. Record any needed narrow upstream patch. No “supports all MDX” claim.

**Exit:** a real linked dictionary is queried from originals on both platforms; required native access and resource delivery are demonstrated. Failing this gate means revise the reader/binding, not silently reintroduce copying or server conversion.

### P1 — catalog, scanning and safe lifecycle

Implement folder linking, read grants, batched discovery, pairing, per-source states, cancellation, activation and atomic index publication. Restore prior catalog independently of backend startup. Add enable/order/unlink and reconnect behavior. Introduce finite resource limits.

**Exit:** a read-only directory works; interrupted refresh preserves healthy registrations; unlink leaves every original byte untouched.

### P2 — lookup contracts and client composition

Add device source references/results, reader factory injection and progressive per-source publication. Preserve exact-case queries. Isolate remote status/cache leases. Add explicit empty-selection and local-only policy handling, including popup-triggered network side effects.

**Exit:** linked HTML sources reach the shared view model without server changes and remain usable with the backend stopped or remote token expired.

### P3 — themed HTML and resource security

Implement inert HTML/CSS preparation, theme injection, scoped local asset hosts, trusted bridge, local links/audio and strict request blocking. Add malicious fixture tests before turning on arbitrary user content. Bind cache versions to policy versions.

**Exit:** offline images/fonts/audio render and theme switching works; no source script or unauthorized file/network request escapes either viewer.

### P4 — existing popup and settings integration

Wire the source body into both existing popups. Preserve V2 output and existing reading context/actions. Mount one HTML viewer, exercise scrolling/focus/back handling and provide per-source recovery feedback. Add folder management settings and localization.

**Exit:** click a word in actual reading and audio-transcript flows; the linked dictionary appears in the same modal with working entry navigation.

### P5 — reliability and release gates

Run the test matrix below against packaged apps. Measure initial linking, metadata preparation, optional index build, reopen, cold/warm query, render latency, peak process memory, active descriptors and added disk bytes separately. Keep P50/P95 and large-entry/resource outliers. Do not invent a universal import-time promise.

Record engine version, fixture hashes/provenance, platform/device, measurements and remaining compatibility limitations. Only enable the feature after the no-copy, offline, security and V2-regression gates pass.

**Next acceptance task:** complete the release gates still open in the [Windows continuation](2026-10-09-linked-local-dictionaries-windows-p5.md). This Android device now has a genuine bundled-app reboot/offline unseen-word/image/audio pass and a verified App Theme contrast correction. Full provider/account/replacement/privacy/security and audio-transcript matrices, controlled resource/descriptor/disk benchmarks, background-retirement recovery UX, other packaged targets and legal clearance remain open. Normal releases stay disabled and catalogs remain `qualified: false`. TLD remains unavailable and the 1,000,000-row admission limit stays unchanged. Obtain approval before any additional corpus transfer, reboot or release enablement.

## 13. Acceptance test matrix

| Area                 | Required tests                                                                                                                                                                                                                                     |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No-copy/read-only    | Link read-only directory; trace writes confined to app-owned metadata/index/cache roots; no full MDX/MDD copy or bulk MDD extraction; source checksums unchanged; originals survive unlink.                                                        |
| Real offline use     | Link, close app, reboot Android, disable network, reopen and lookup previously unqueried words/resources with backend stopped. Repeat desktop cold start. Cached previous answers do not satisfy this test.                                        |
| Android grants       | Permission persisted, revoked, provider missing, removable volume removed, invalid/virtual documents, non-seekable descriptor, grant release with multiple registrations. No `rw` or all-files permission workaround.                              |
| Discovery            | Nested directories, uppercase extensions, several MDXs, missing/orphan/multipart MDD, ambiguous companions, duplicate roots, traversal limits, partial enumeration, cancellation.                                                                  |
| Native correctness   | Supported versions/codecs/encodings, huge offsets, invalid block sizes, truncated files, decompression limits, checksum failures, descriptor cleanup and worker restart.                                                                           |
| Words                | Exact case, normalization fallback, `A/a`, `US/us`, repeated keys, multiple records, phrases, Unicode, redirects/chains/cycles and a definite miss.                                                                                                |
| Resources            | Correct source-scoped CSS/images/fonts/audio, CSS-relative URLs, archive separators, fragment links, case collisions, duplicate resource names, missing optional assets, large resource streaming/limits.                                          |
| Replacement          | Replace MDX or MDD or CSS, reindex/cancel race, old in-flight response, source removed while popup open, no mixed old-entry/new-resource presentation. Document quick-fingerprint limits.                                                          |
| Viewer security      | Scripts/events, forms, iframes/object/embed, meta refresh/base, script URLs, remote CSS/fonts/srcset, traversal, local file leakage, CSS import cycles, spoofed bridge messages, DOM clobbering, malformed MIME and unwanted navigation/downloads. |
| Popup UX             | Both platforms, original click context, cross-entry lookup, duplicate records, source tab order, long entry/table, light/dark switch, RTL UI/LTR English content, accessibility, focus/back/Escape, no hidden audio.                               |
| Provider composition | Local result published before slow remote, remote 401/offline/expiry does not clear local, local miss does not enable online fallback, explicit empty selection stays empty, all linked sources unavailable gives recovery actions.                |
| Account/lifecycle    | Active popup closes/clears on account change, installations persist locally, no source paths in sync or telemetry, no content leak into another account’s learned-word history, offline entry remains accessible in supported app state.           |
| Regression           | Existing V2 rendering, public dictionary API, structured cache policy and unrelated dictionary/AI workflows retain their prior behavior unless explicitly gated by local-only policy.                                                              |

Use small synthetic redistributable fixtures in CI; keep privately licensed dictionaries outside the repository. Real dictionaries can be used in local compatibility testing with recorded hashes and permitted provenance.

Follow the repo’s actual verification commands and playbooks. The reviewed root guidance lists `pnpm test:ci`, `pnpm test:desktop:smoke` and `pnpm test:desktop:e2e`; add focused native-core tests and a new Android folder-link/offline E2E flow. Recheck scripts before running them. These commands were **not run** for this planning deliverable. [R2]

## 14. Completion checklist

- [ ] User chooses a folder on Desktop and Android; originals are never copied by this feature.
- [ ] Native access is persisted and verified, including a reboot/offline Android test.
- [ ] Supported MDX/MDD pairs and companion resources are discovered and grouped correctly.
- [ ] Direct reader retrieves requested records/resources without a whole-content conversion step.
- [ ] Any optional index is rebuildable, source-bound and atomically published outside the source folder.
- [ ] Linked files remain the runtime content source and are never deleted during unlink/cleanup.
- [ ] Local results are typed separately from V2 and do not depend on remote readiness/auth/cache leases.
- [ ] Actual click-to-lookup popups display themed HTML with local resources and internal navigation.
- [ ] Dictionary scripts and unauthorized resource/network/native access are blocked.
- [ ] Explicit local-only/empty selection is respected, including automatic popup side effects.
- [ ] Source replacement, missing folders, revoked permission and cancellation are recoverable.
- [ ] V2 and online dictionary regressions pass; compatibility and performance evidence is recorded.

**Release definition:** a user links a local directory, restarts offline, clicks an unseen word, and sees its dictionary entry and available local resources in the existing popup—without a full-file copy, conversion, server or prior lookup cache.

## Sources and review boundaries

Code observations refer to the pinned baseline, not a claim that no later commit exists when implementation starts. The implementation choices above are proposals. Reader behavior, Android integration and performance require the specified prototype and tests.

### Repository evidence

Baseline and repository guidance: [R1], [R2]. Shared lookup and selection: [R3], [R4], [R5], [R6]. Existing popup/viewer code: [R7], [R8], [R9], [R10]. Desktop access, importer, dependencies and runtime/cache boundaries: [R11], [R12], [R13], [R14], [R15].

[R1]: https://github.com/lumoralingo/lumoralingo/commit/d19c34bfc4b247968222a8abb227674576700a6c
[R2]: https://github.com/lumoralingo/lumoralingo/blob/d19c34bfc4b247968222a8abb227674576700a6c/AGENTS.md
[R3]: https://github.com/lumoralingo/lumoralingo/blob/d19c34bfc4b247968222a8abb227674576700a6c/packages/shared/src/utils/dictionaryLookupReader.ts
[R4]: https://github.com/lumoralingo/lumoralingo/blob/d19c34bfc4b247968222a8abb227674576700a6c/packages/shared/src/utils/dictionaryLookupModel.ts
[R5]: https://github.com/lumoralingo/lumoralingo/blob/d19c34bfc4b247968222a8abb227674576700a6c/packages/shared/src/utils/dictionarySourceSelection.ts
[R6]: https://github.com/lumoralingo/lumoralingo/blob/d19c34bfc4b247968222a8abb227674576700a6c/packages/shared/src/hooks/useWordExplainer.ts
[R7]: https://github.com/lumoralingo/lumoralingo/blob/d19c34bfc4b247968222a8abb227674576700a6c/apps/web/src/components/reading/WordInspector.tsx
[R8]: https://github.com/lumoralingo/lumoralingo/blob/d19c34bfc4b247968222a8abb227674576700a6c/apps/mobile/src/components/DictionaryModal.tsx
[R9]: https://github.com/lumoralingo/lumoralingo/blob/d19c34bfc4b247968222a8abb227674576700a6c/apps/mobile/src/components/useDictionaryTabs.ts
[R10]: https://github.com/lumoralingo/lumoralingo/blob/d19c34bfc4b247968222a8abb227674576700a6c/apps/web/src/components/Dictionary/DangerousHtml.tsx
[R11]: https://github.com/lumoralingo/lumoralingo/blob/d19c34bfc4b247968222a8abb227674576700a6c/apps/desktop/src/main/fileSystemIpc.ts
[R12]: https://github.com/lumoralingo/lumoralingo/blob/d19c34bfc4b247968222a8abb227674576700a6c/packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/importers/mdict.py
[R13]: https://github.com/lumoralingo/lumoralingo/blob/d19c34bfc4b247968222a8abb227674576700a6c/apps/mobile/package.json
[R14]: https://github.com/lumoralingo/lumoralingo/blob/d19c34bfc4b247968222a8abb227674576700a6c/docs/playbooks/dictionary-runtime.md
[R15]: https://github.com/lumoralingo/lumoralingo/blob/d19c34bfc4b247968222a8abb227674576700a6c/packages/shared/src/clientCache/resources/dictionary.ts

### Primary technical references

Android directory grants and file descriptors: [E1], [E2]. Electron directory/bookmark API: [E3]. Candidate direct-reader documentation: [E4]. Local WebView resource hosting: [E5]. Electron isolation and protocol guidance: [E6], [E7]. React Native WebView controls: [E8].

[E1]: https://developer.android.com/training/data-storage/shared/documents-files
[E2]: https://developer.android.com/reference/android/content/ContentResolver
[E3]: https://www.electronjs.org/docs/latest/api/dialog
[E4]: https://docs.rs/mdictlib/latest/mdictlib/
[E5]: https://developer.android.com/develop/ui/views/layout/webapps/load-local-content
[E6]: https://www.electronjs.org/docs/latest/tutorial/security/
[E7]: https://www.electronjs.org/docs/latest/api/protocol
[E8]: https://github.com/react-native-webview/react-native-webview/blob/master/docs/Reference.md
