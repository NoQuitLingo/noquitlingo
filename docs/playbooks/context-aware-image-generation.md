---
name: Context-Aware Image Generation
description: Use when modifying sentence/context image generation, WordInspector image-check streaming, or generated image storage.
---

# Context-Aware Image Generation

Use this playbook when changing visual-aid generation for word or sentence explanations.

## Ownership

- Service: `app/services/ai_tools/image_generation.py`.
- Provider: Zhipu GLM-Image.
- Feature flag: `ENABLE_IMAGE_GENERATION` in environment configuration.

## Runtime Contract

- The LLM analyzes sentence context to decide whether a visual aid helps understanding.
- Image usefulness detection runs in parallel with text explanation to reduce perceived latency.
- Generated images currently use inline bytes in `generated_images`; the managed-link schema below is a prerequisite, not a completed runtime cutover.
- `WordInspector` receives `image_check` events via SSE and uses those events to trigger or display generation state.

## Managed Storage Conversion

`5fb8c1d3a6e7` / Desktop revision 23 adds a nullable `managed_object_id`
with `RESTRICT` and permits exactly one storage representation: inline bytes or
a typed managed link. Schema conversion preserves every cache UUID, word/context
identity, sentence/prompt, model/MIME, timestamp and byte sequence, including
empty or invalid historical values for later explicit review. It neither calls a
provider nor removes duplicate physical bytes or invents liveness references.
A structural downgrade refuses populated links; use coordinated backup recovery.
The managed writer/authorized reader and explicit retained-byte conversion must
land before treating this schema as a storage cutover.

## Guardrails

- Do not instantiate feature-local LLM clients; image decision/explanation flows should continue through shared LLM service patterns.
- Do not move generated image persistence to filesystem paths without a migration and cleanup strategy.
- Keep `ENABLE_IMAGE_GENERATION` as the runtime kill switch for provider calls.
