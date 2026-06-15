# Mobile Intensive Listening Parity Design

## Scope

Align native mobile Intensive Listening with the web mobile core workflow for podcast episodes. This phase covers Focus Listening and server-backed study basket sync. It does not attempt full playback-control parity such as A-B loop, sentence step buttons, or review-screen audio replay.

## User Experience

Podcast player pages expose a Focus/Intensive mode switch. Focus mode hides the transcript until a sentence is selected or revealed by existing transcript behavior, surfaces unclear-mark controls in the session tools, and allows marking the selected sentence as unclear. Marking an unclear sentence records it, optionally replays the sentence according to the existing replay-count setting, and allows the user to replay, remove, clear, or enqueue unclear marks into Podcast Review.

Intensive mode keeps the transcript visible and preserves existing lookup, bookmark, collocation, and subtitle-offset behavior.

## Data Flow

Native study basket state hydrates from local scoped storage first, then from `/api/study-basket/{source_type}/{content_id}` for podcast and audiobook content when available. Local storage remains an offline cache and fallback. Changes to lookup items, bookmarks, and unclear marks are saved locally and debounced to the server using the same backend contract as web.

Mobile-local item shapes are mapped to backend study basket shapes at the state boundary. Unclear marks get stable keys, sentence index, source id, start/end times when the player can infer them, and mark/jump metadata when available. Missing metadata falls back conservatively so existing locally stored items remain usable.

## Implementation Boundaries

- Add a `studyBasketApi` wrapper in `packages/api` for GET and PUT.
- Extend the mobile unified player state hook to optionally sync server state while preserving AsyncStorage fallback.
- Wire `FocusUnclearPanel` into the native podcast session tools and replace the hard-coded inactive Focus mode with state.
- Update mobile layout tests and player state tests around the new tool section and sync behavior.

## Verification

Run focused package and mobile tests for the API endpoint wrapper, mobile unified player local state, and mobile layout. Use SubAgent review after implementation, then apply only review findings that are technically justified and within this scope.
