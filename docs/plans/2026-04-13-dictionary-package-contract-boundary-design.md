# Dictionary Package Contract Boundary Design

Date: 2026-04-13
Status: Approved
Owner: Backend

## Context

The repository already extracted shared dictionary schemas, parsers, HTML helpers, and local runtime logic into `packages/python/lumoralingo_dictionary/`. The next maintainability step is not more code sharing by itself. The next step is to turn that shared package into the canonical contract boundary for dictionary capabilities.

The desired end state is:

- code stays inside the current monorepo
- the shared package is installable and publishable to a private package source
- backend code depends on dictionary contracts, not concrete runtime details
- `dictionary-service` and local SQLite lookup are both implementations of the same contract
- compatibility shims do not need to be preserved because there is no external customer-facing dependency on current import paths

## Goals

- Keep dictionary code in the current monorepo.
- Make `lumoralingo_dictionary` a first-class Python package for both local workspace use and private publishing.
- Define a canonical contract layer that the backend depends on.
- Make local runtime and remote runtime choices composition concerns, not domain concerns.
- Remove compatibility shim layers that obscure the real ownership boundary.
- Improve build, install, and import verification so package boundaries are enforced by tests.

## Non-Goals

- Do not split the dictionary code into a separate git repository.
- Do not redesign Collins or LDOCE payload schemas.
- Do not remove `dictionary-service` as a runtime option.
- Do not introduce deprecation adapters solely for backward compatibility.
- Do not add distributed cache or external service discovery.

## Current Problems

### 1. Shared package exists, but contract ownership is still implicit

The package currently owns implementation code, but the main backend still defines its own protocol boundary in `app/services/dictionary/query_service.py`. That means the package is shared code, not yet the canonical dictionary contract.

### 2. Packaging is usable, but not hardened enough for long-term publishing

The package has its own `pyproject.toml`, but it still uses a flat layout and hand-maintained package lists. That is workable inside the repo, but it is not the cleanest foundation for build isolation, install verification, and private publishing.

### 3. Import boundaries are still blurred by app-level shims

The repository still contains compatibility modules under:

- `app/models/dictionary/*`
- `app/services/dictionary/collins_parser.py`
- `app/services/dictionary/ldoce_parser.py`

These paths obscure the canonical source of truth and keep app code coupled to legacy boundaries.

### 4. The old `DictionaryManager` still coexists with the new runtime package

`app/services/dictionary/dictionary.py` still provides asset/resource serving and legacy lookup flows. It is not the target of this design, but it is a known residual boundary that should not be allowed to redefine the new shared package contract.

## Options Considered

### Option 1: Keep one shared package and promote contracts inside it

Pros:

- smallest architectural change from current state
- preserves monorepo simplicity
- supports local workspace use and private publishing
- allows immediate dependency inversion without splitting release units

Cons:

- one package still contains both contracts and default implementations

### Option 2: Split into separate contracts and runtime packages inside the monorepo

Pros:

- cleanest dependency separation
- strongest theoretical modularity

Cons:

- higher packaging and versioning complexity now
- extra CI and release surface before it is necessary

### Option 3: Move dictionary code to a separate git repository

Pros:

- strongest organizational separation

Cons:

- highest coordination cost
- cross-repo changes become slower
- unnecessary because all primary consumers still live in this repo

## Recommendation

Choose Option 1.

Keep the code in the current monorepo, keep one shared package, and promote explicit contracts inside that package. This gives the maintenance benefits of dependency inversion and publishable boundaries without the cost of a repo split or a premature multi-package architecture.

## Proposed Package Structure

Move the shared package to a standard `src/` layout and separate stable contracts from default implementations.

```text
packages/python/lumoralingo_dictionary/
  pyproject.toml
  src/lumoralingo_dictionary/
    __init__.py
    contracts/
      __init__.py
      query.py
      backend.py
    schemas/
      __init__.py
      collins.py
      ldoce.py
    parsers/
      __init__.py
      collins.py
      ldoce.py
    runtime/
      __init__.py
      cache.py
      backends.py
      query.py
    html.py
    factories.py
```

Ownership rules after this change:

- `contracts/`: stable interfaces and type-level boundaries
- `schemas/`: stable structured payload models
- `parsers/`: shared parser implementations and parser helpers
- `runtime/`: default local runtime implementation
- `factories.py`: canonical assembly helpers for local runtime construction

## Contract Boundary

The package should become the canonical owner of dictionary contracts.

Recommended public contract types:

- `DictionaryQueryService`
- `DictionaryBackend`
- `DictionarySource`

The backend should import contracts from the package, not define its own duplicate protocol.

Desired dependency direction:

- app routers/services -> `lumoralingo_dictionary.contracts`
- local runtime -> `lumoralingo_dictionary.contracts`
- remote client -> `lumoralingo_dictionary.contracts`
- `dictionary-service` -> `lumoralingo_dictionary.contracts` + runtime implementation

This keeps the backend dependent on signatures and schemas, while allowing multiple implementations behind the same boundary.

## Composition Boundary

The main backend should still keep an app-level composition module because configuration is an app concern. But that module should not define the contract any more.

Recommended role for `app/services/dictionary/query_service.py`:

- read app settings
- choose local or remote implementation
- return a value typed as the shared contract
- avoid redefining protocols or schemas already owned by the package

This keeps the app responsible for wiring and the package responsible for the dictionary domain boundary.

## Packaging Strategy

The package should support two consumption modes:

1. monorepo-local development and tests
2. private package publishing and installation

Recommended packaging rules:

- use `src/` layout
- use standard package discovery rather than manually listing packages
- keep package metadata complete enough for private publishing
- make build/install/import checks part of verification

The release unit to publish is the shared package, not the `dictionary-service` application.

## Shim Policy

Because there are no external customer-facing consumers depending on current shim paths, this work does not need a deprecation phase.

Recommended policy:

- remove compatibility shims as part of the migration
- update app imports directly to canonical package paths
- keep only app-level composition modules that still serve a real assembly role

That means these categories should move toward removal rather than long-term preservation:

- `app/models/dictionary/*`
- parser re-export shims under `app/services/dictionary/*`

## Verification Strategy

This design should be protected by tests at package boundary level, not only runtime behavior level.

Minimum required verification:

- package build smoke test
- package install/import smoke test
- public API import test for `contracts`, `schemas`, `parsers`, and factories
- local runtime contract tests
- remote client contract tests
- `dictionary-service` route contract tests
- main-backend composition tests for `local` vs `remote` selection

Critical regressions to prevent:

- the package builds in-repo but fails when installed cleanly
- backend code bypasses contracts and imports runtime details directly
- route payloads drift from shared schemas
- local and remote implementations no longer satisfy the same interface

## Residual Boundary

`app/services/dictionary/dictionary.py` remains a residual legacy boundary for asset/resource serving and older lookup flows. This design does not remove it yet.

The important rule for this phase is:

- do not let the legacy manager redefine the new canonical dictionary contract

That cleanup can be a later phase after the package contract boundary is hardened.

## Success Criteria

This design is successful when:

- `lumoralingo_dictionary` is the canonical owner of dictionary contracts and schemas
- the package is structured for clean private publishing
- backend code depends on package contracts instead of app-local protocol duplicates
- compatibility shims are removed where they no longer serve a real role
- package-focused verification makes boundary regressions visible immediately
