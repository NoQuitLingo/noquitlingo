# Dictionary Legacy Lookup Adapter Design

Date: 2026-04-13
Status: Approved
Owner: Backend

## Context

The legacy backend `DictionaryManager` has been removed, and structured dictionary ownership now lives in the shared package plus the app query composition layer. However, the old frontend path `POST /api/dictionary/lookup` still matters because keeping the path avoids immediate frontend changes.

The desired end state is:

- keep the legacy HTTP path for frontend stability
- do not restore `DictionaryManager`
- implement the endpoint as a thin adapter over canonical structured query services
- keep resource serving and structured query ownership boundaries intact

## Goals

- Restore `POST /api/dictionary/lookup` without reviving the old legacy manager.
- Keep frontend request path and response shape stable enough that no frontend code changes are needed.
- Build the response by composing current canonical structured dictionary calls.
- Keep the implementation small, local, and explicit.

## Non-Goals

- Do not reintroduce HTML aggregation infrastructure outside the router/adapter layer.
- Do not recreate multi-dictionary scanning logic just for this endpoint.
- Do not add new backend-owned dictionary contracts beyond the existing shared package contracts.

## Options Considered

### Option 1: Keep the path removed

Pros:

- cleanest backend architecture

Cons:

- forces frontend changes now
- creates avoidable integration churn

### Option 2: Restore the path as a thin adapter over structured query services

Pros:

- frontend path stays unchanged
- backend ownership model stays clean
- minimal implementation size

Cons:

- keeps one legacy-shaped response in the router surface

### Option 3: Restore the path with a new app-level service layer

Pros:

- more explicit separation if the adapter grows later

Cons:

- unnecessary indirection for a small compatibility wrapper

## Recommendation

Choose Option 2.

Implement `POST /api/dictionary/lookup` as a thin adapter in the dictionary router. It should call `dictionary_query_service.lookup_collins(..., include_raw_html=True)` and `lookup_ldoce(..., include_raw_html=True)`, then map successful responses back into the legacy result list shape.

## Response Strategy

The endpoint should preserve the legacy envelope:

```json
{
  "results": [
    {
      "dictionary": "Collins COBUILD",
      "entry": "word",
      "definition": "<html>...",
      "source_dir": "collins"
    }
  ]
}
```

Rules:

- include only sources that return `found=True` and non-empty `raw_html`
- keep the result order deterministic
- swallow per-source failures into logging plus omission, not global hard failure
- if both sources fail, return the old-style empty result envelope with an error message

## Ownership Boundary

- router adapter owns legacy response shaping only
- `dictionary_query_service` owns source lookup composition
- shared package owns schemas, parsers, contracts, and local runtime

This keeps the old path alive without letting it become a new center of ownership.

## Success Criteria

- frontend can continue calling `POST /api/dictionary/lookup`
- no code path imports or restores `DictionaryManager`
- the adapter uses structured query services internally
- tests prove the adapter shape and failure handling
