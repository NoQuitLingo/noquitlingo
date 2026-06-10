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
- Generated images are stored as raw bytes in PostgreSQL (`generated_images`).
- `WordInspector` receives `image_check` events via SSE and uses those events to trigger or display generation state.

## Guardrails

- Do not instantiate feature-local LLM clients; image decision/explanation flows should continue through shared LLM service patterns.
- Do not move generated image persistence to filesystem paths without a migration and cleanup strategy.
- Keep `ENABLE_IMAGE_GENERATION` as the runtime kill switch for provider calls.
