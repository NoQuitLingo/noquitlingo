# Cross-Platform Audio Architecture Design

**Date:** 2026-07-07  
**Updated:** 2026-07-08

## Decision

Defer `react-native-audio-api` for now.

The current product does not have an exposed, must-use surface that justifies
keeping a new native audio dependency, Expo plugin configuration, patch, smoke
scripts, and candidate routing. Earlier spike work showed potential value for
future Voice, PCM playback, recording, waveform, and audio-analysis features,
but those are not active product requirements today.

The consolidation target remains:

```text
Product behavior should be cross-platform.
Audio implementation may remain platform-specific behind stable capability interfaces.
```

## Current Runtime Direction

| Surface | Runtime decision |
| --- | --- |
| Android Podcast normal playback | Keep custom Media3 backend. |
| Android Podcast Live CC | Keep Media3 decoded playback PCM tap. |
| iOS/non-Android mobile Podcast Live CC | Keep existing playback sample stream where available. |
| Web/Desktop Podcast playback and Live CC | Keep existing browser/Electron behavior behind product contracts. |
| Dictionary and TTS | Keep `expo-audio`; do not add Audio API short-playback routing. |
| Voice response playback | Keep PCM-to-WAV temp-file playback through `expo-audio` until Voice is a current product surface again. |
| Voice recording | Keep `expo-audio` recording. Deprecated Voice surfaces remain marked as deprecated. |
| Audiobook / Intensive player | Keep `expo-audio` inline playback and the dedicated audiobook progress contract. |

## What Was Removed From The Candidate Spike

The cleanup removes the Audio API dependency path rather than promoting it:

1. No `react-native-audio-api` dependency.
2. No Expo Audio API plugin configuration.
3. No pnpm patch for Audio API.
4. No `EXPO_PUBLIC_AUDIO_API_*` product or smoke flags.
5. No Audio API candidate backend, short-playback service, inline player, device smoke scripts, package-impact reports, or acceptance playbook.
6. No product route switches to Audio API.

## What Remains

Keep the capability-driven model because it solves a real architecture problem
without requiring a new native dependency.

The shared capability model describes what a backend can do, for example:

- background playback
- lock-screen controls
- native queue
- native auto-next
- durable native progress
- Live CC source type
- local/remote playback
- remote cache
- playback rate

Podcast code can use this model while still choosing only current supported
backends: `media3` and `expo-audio`.

## Live CC Boundary

Live CC must use playback audio, not microphone capture.

| Backend/source | Live CC meaning |
| --- | --- |
| Android Media3 PCM tap | Valid decoded playback PCM on the same playback timeline. |
| iOS/non-Android `expo-audio` sample stream | Valid only where the platform reports supported playback sampling. |
| Android `expo-audio` visualizer data | Not valid Live CC PCM. |
| Web browser path | Browser-owned behavior; capability-gate availability. |

This is already a cross-platform product contract even though the underlying
transport differs by platform.

## When To Reconsider Audio API

Re-open the Audio API work only when one of these becomes a near-term product
requirement:

1. Voice response playback needs lower latency by avoiding PCM-to-WAV temp files.
2. Voice recording needs explicit WAV/PCM output or client-side preprocessing.
3. Recording waveform, input-level feedback, or pronunciation analysis is needed.
4. A verified iOS/Web playback-audio tap can simplify Live CC without regressing timing.
5. A full Android Podcast replacement spike proves Media3 parity.

Any future reintroduction must include:

1. Native iOS and Android rebuild evidence.
2. Package size and license review.
3. Product-surface acceptance, not only synthetic playback smokes.
4. A clear rollback path to existing `expo-audio` or Media3 behavior.
5. Guard tests proving Podcast default routing is not changed unless its parity gate passes.

## Android Podcast Replacement Gate

Replacing Android Media3 remains a separate decision. A replacement must prove:

1. Background playback continues with the screen off.
2. Lock-screen play, pause, seek, next, and previous work.
3. Native or equivalent queue supports current plus lookahead items.
4. Auto-next occurs without a JS-driven player restart.
5. Progress and completion survive JS suspension and foreground reconciliation.
6. Live CC receives decoded playback PCM16 mono 16 kHz, or an equivalent backend-normalized stream.
7. Remote proxy playback and local/offline playback both work.
8. Remote cache behavior matches the current Media3 cache contract.
9. Playback-rate changes do not break Live CC timing.
10. Package size and license obligations are acceptable.

Until every item is proven, Media3 remains the Android podcast high-reliability backend.

## Verification

After the cleanup, the expected evidence is:

```powershell
rg "react-native-audio-api|EXPO_PUBLIC_AUDIO_API|AudioApi|audioApi|AUDIO_API" apps/mobile packages/shared pnpm-lock.yaml pnpm-workspace.yaml
pnpm --filter @lumoralingo/mobile exec vitest run src/services/podcastPlaybackBackend.test.ts src/utils/noExpoAvDependency.test.ts src/features/player/mobileUnifiedPlayerLayout.test.ts
pnpm --filter @lumoralingo/mobile typecheck
```

The first command should return no product/runtime source references. Documentation
may still mention Audio API only as a deferred option and historical design note.
