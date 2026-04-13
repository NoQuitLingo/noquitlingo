# Dictionary Boundary Hardening Design

Date: 2026-04-13
Status: Approved
Owner: Backend

## Context

The repository already completed the main dictionary architecture shift:

- `packages/python/lumoralingo_dictionary/` is now the canonical owner of dictionary contracts, schemas, parsers, and local runtime behavior
- the main backend composes local vs remote dictionary querying through `app/services/dictionary/query_service.py`
- backend resource serving is narrowed to `app/services/dictionary/resource_service.py`
- `apps/services/dictionary-service/` is the standalone remote runtime
- `POST /api/dictionary/lookup` remains only as a thin compatibility adapter over structured query services

That means the architecture is mostly in the right place. The remaining issues are now mostly about maintainability and cognitive load rather than missing capabilities.

Current residual problems:

- some long-term documentation still describes removed boundaries or old ownership
- `app/AGENTS.md` still lists deleted dictionary files and old responsibilities
- `app/services/dictionary/query_service.py` still contains an app-local `LocalDictionaryQueryService` subclass that is no longer needed for composition
- test coverage is strong for core behavior, but there is still room for a few guardrail tests that protect the new ownership model from regressing

The user wants the next step to favor maintainability, reduce cognitive load, and avoid over-design.

## Goals

- Reduce residual ambiguity in dictionary ownership.
- Lower maintenance and onboarding cost by making code and documentation match the real architecture.
- Add only the smallest guardrails needed to prevent regression.
- Keep the current runtime model and HTTP surface stable.

## Non-Goals

- Do not introduce new abstraction layers, facades, or packages.
- Do not redesign dictionary schemas or API shapes.
- Do not move dictionary resource serving into the shared package just for theoretical purity.
- Do not change frontend call paths, including `POST /api/dictionary/lookup`.
- Do not expand the work into broad operational platform work unless it directly reinforces the current boundary.

## Options Considered

### Option 1: Documentation and cleanup only

Pros:

- smallest change set
- lowest implementation risk
- immediately improves architectural clarity

Cons:

- leaves some regression risk if future code changes reintroduce app-local ownership patterns

### Option 2: Small boundary hardening pass with targeted guardrails

Pros:

- improves clarity and adds a few high-value protections
- still keeps the scope small
- aligns best with maintainability and low cognitive load

Cons:

- slightly more work than documentation-only cleanup

### Option 3: Further runtime unification across app and shared package

Pros:

- could reduce some implementation duplication over time

Cons:

- higher design risk
- easier to slip into premature abstraction
- not the highest-value next step given the current code state

## Recommendation

Choose Option 2.

The next step should be a narrow hardening pass:

- remove misleading residual code where it no longer serves a purpose
- update the single documentation source of truth (`AGENTS.md`)
- add a few boundary guardrail tests

This preserves the current architecture, improves maintainability, and avoids introducing any new conceptual layer.

## Proposed Scope

### 1. Simplify app query composition

`app/services/dictionary/query_service.py` should stay an app-level composition module only.

Its role should be limited to:

- reading app settings
- choosing local vs remote implementation
- returning a value typed as the shared `DictionaryQueryService` contract

The app-local `LocalDictionaryQueryService` subclass should be removed if it adds no app-specific behavior. The file should prefer direct composition with shared factory/runtime helpers instead of subclassing for no reason.

This reduces one more misleading ownership signal.

### 2. Update long-term repository memory

`AGENTS.md` is the authoritative source, and the user explicitly wants only that file updated because `CLAUDE.md` and `GEMINI.md` are derived from it.

The dictionary-related sections in `AGENTS.md` should be aligned with the real architecture:

- remove stale references to deleted app-local parser/schema ownership
- keep the canonical package boundary explicit
- keep the app resource/query composition boundary explicit
- keep the managed runtime and microservice contracts explicit

The goal is that a future contributor can read `AGENTS.md` and reach the correct mental model without reading commit history.

### 3. Add regression guardrails, not broad new coverage

Testing should stay focused on protecting the architecture rather than adding many more behavior tests.

Recommended additions are:

- a composition test that proves local mode uses the shared local factory/runtime path
- a small import-boundary or ownership test that makes it harder to reintroduce app-local parser/schema centers
- any missing narrow test around current dictionary resource fallback behavior only if that behavior is meant to remain supported

The test bar should be: small, direct, high-signal.

## What Not To Do

To keep the work maintainable and avoid over-design, this phase should explicitly avoid:

- introducing a new app-level dictionary facade
- splitting contracts and runtime into more packages
- moving resource-serving logic into a generalized shared abstraction without a concrete need
- redesigning the legacy lookup adapter into a larger compatibility layer
- building a large observability or health framework around the dictionary service

## Architecture After This Pass

After this work, the ownership model should remain:

- shared package: contracts, schemas, parsers, local runtime, assembly helpers
- app query composition: mode selection and app configuration wiring only
- app resource service: resource lifecycle and resource lookup only
- standalone dictionary-service: remote runtime host over HTTP
- router adapter: legacy response shaping only for `POST /api/dictionary/lookup`

No new center of dictionary ownership should be introduced.

## Success Criteria

This pass is successful when:

- `app/services/dictionary/query_service.py` is reduced to true composition logic only
- `AGENTS.md` accurately reflects the current dictionary architecture
- there are targeted tests that make boundary regression harder
- no frontend API path changes are required
- the codebase is simpler to understand than before, not more abstract
