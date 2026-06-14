## Voice Practice Rename Design

The existing `/voice` learning flow is implemented under the internal name `negotiation`, which is misleading because the feature is a voice-based word practice flow over Dictionary, EPUB, and RSS sources.

Rename the feature end to end to `voice practice` while preserving behavior:

- Keep the user-facing `/voice` route.
- Rename backend API routing from `/api/negotiation/*` to `/api/voice-practice/*`.
- Rename backend router, schemas, service, and tests from `negotiation` to `voice_practice`.
- Rename the web component from `NegotiationInterface` to `VoicePracticeInterface` and update its API calls.
- Rename the shared hook from `useNegotiationSession` to `useVoicePracticeSession`.
- Regenerate or update generated API type artifacts if the project tooling requires it.

This migration intentionally does not keep compatibility routes for `/api/negotiation/*`, because the old naming should stop being part of the active product surface.
