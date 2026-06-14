# Voice Practice Rename Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Rename the misleading `negotiation` feature surface to `voice practice` while preserving the `/voice` learning experience.

**Architecture:** Keep the web `/voice` route as the user entry point. Rename the backend API prefix to `/api/voice-practice`, rename backend modules and frontend/shared symbols, then update tests and generated API artifacts to match the new route names.

**Tech Stack:** FastAPI, Pydantic, pytest, React, Vite, TypeScript, pnpm, uv.

---

### Task 1: Backend Route And Service Rename

**Files:**
- Rename: `app/api/routers/ai_tools/negotiation.py` -> `app/api/routers/ai_tools/voice_practice.py`
- Rename: `app/models/ai_tools/negotiation_schemas.py` -> `app/models/ai_tools/voice_practice_schemas.py`
- Rename: `app/services/ai_tools/negotiation_service.py` -> `app/services/ai_tools/voice_practice_service.py`
- Modify: `app/api/routers/ai_tools/__init__.py`
- Modify imports in renamed backend files.

**Steps:**
1. Rename files with `Move-Item` or equivalent non-destructive file move.
2. Change router prefix from `/api/negotiation` to `/api/voice-practice`.
3. Rename imported schema/service symbols to `voice_practice_*` where they represent module-level singletons.
4. Run targeted backend tests after updating tests in Task 3.

### Task 2: Web And Shared Rename

**Files:**
- Rename: `apps/web/src/components/voice/NegotiationInterface.tsx` -> `apps/web/src/components/voice/VoicePracticeInterface.tsx`
- Modify: `apps/web/src/views/VoiceMode.tsx`
- Rename: `packages/shared/src/hooks/useNegotiationSession.ts` -> `packages/shared/src/hooks/useVoicePracticeSession.ts`
- Modify: `packages/shared/src/index.ts`
- Modify: `packages/shared/src/hooks/index.ts`

**Steps:**
1. Rename the component and default export to `VoicePracticeInterface`.
2. Update `/api/negotiation/*` calls to `/api/voice-practice/*`.
3. Rename the shared hook and exported types from `Negotiation*` to `VoicePractice*`.
4. Update imports and barrel exports.

### Task 3: Tests, Security Audit, And Verification Scripts

**Files:**
- Rename: `tests/test_negotiation_context.py` -> `tests/test_voice_practice_context.py`
- Rename: `tests/test_negotiation_integration.py` -> `tests/test_voice_practice_integration.py`
- Rename: `tests/test_negotiation_router.py` -> `tests/test_voice_practice_router.py`
- Rename: `tests/test_negotiation_service.py` -> `tests/test_voice_practice_service.py`
- Modify: `tests/security/test_route_auth_policy.py`
- Modify: `tests/test_sensitive_endpoints_auth_required.py`
- Modify: `tests/verification/verify_context_gen.py`
- Modify: `scripts/security/route_auth_audit.py`

**Steps:**
1. Update imports and route strings from negotiation to voice practice.
2. Update test names where practical.
3. Run targeted pytest commands for renamed tests and auth-policy tests.

### Task 4: Generated API Artifacts And Docs References

**Files:**
- Modify or regenerate: `packages/api/src/schema.d.ts`
- Modify or regenerate: `apps/web/src/types/schema.d.ts`
- Modify or regenerate: `apps/web/openapi.json`
- Modify relevant docs that describe current source paths or current product behavior.

**Steps:**
1. Prefer the project type generation command if available: `pnpm turbo gen:types`.
2. If generation is unavailable, update only route path and operation naming references needed by typecheck.
3. Leave historical plans unchanged unless they describe active current architecture.

### Task 5: Verification

**Commands:**
- `uv run pytest tests/test_voice_practice_context.py tests/test_voice_practice_integration.py tests/test_voice_practice_router.py tests/test_voice_practice_service.py tests/test_sensitive_endpoints_auth_required.py tests/security/test_route_auth_policy.py -q`
- `pnpm --filter @lumoralingo/web run typecheck`

**Expected:**
- Backend targeted tests pass.
- Web typecheck passes or reports unrelated pre-existing failures, which must be documented.
