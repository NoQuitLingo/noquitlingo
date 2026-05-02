# Podcast Realtime Captions Design

## Context

Podcast playback already has two caption-related paths:

- Normal playback uses `PodcastContext` and the persistent `PlayerBar` for global audio playback.
- Intensive listening uses `/player/podcast/:id` with persisted `transcript_segments` rendered by `AudioContentRenderer`.
- The Voxtral realtime experiment currently lives under `/debug/voxtral-realtime` and streams microphone PCM16 chunks to a vLLM-compatible WebSocket.

This design adds a first realtime-caption prototype to normal podcast playback. It intentionally does not replace batch podcast transcription or the intensive listening transcript flow.

## Goals

- Display live captions while a podcast episode is playing in normal playback.
- Trigger captions from the existing podcast player UI.
- Send the same currently playing local audio to the existing Voxtral realtime WebSocket protocol.
- Keep the first version small, local-only, and easy to discard or evolve.

## Non-Goals

- Persist realtime captions as official podcast transcripts.
- Support remote RSS audio streams in the first prototype.
- Replace the existing desktop/local batch transcription flow.
- Add provider-agnostic realtime transcription before the first provider works end to end.

## Chosen Approach

Add a `Live CC` toggle to normal podcast playback. The toggle starts a client-side audio tap from the existing `PodcastContext` `HTMLAudioElement`, converts the audio to 16 kHz PCM16, and sends it to the existing Voxtral realtime WebSocket.

This is preferred over a backend audio streamer because it captions the audio the user actually hears and avoids implementing server-side range reading, seeking, pause/resume mirroring, and decode timing. The first version requires local/downloaded audio so browser cross-origin audio capture does not block the Web Audio graph.

## Trigger And Audio Flow

The trigger appears in `PlayerBar`:

- Desktop footer: compact `CC Live` control near speed controls.
- Mobile hub: same action inside the mobile player controls.

Start flow:

1. User starts normal podcast playback.
2. User clicks `CC Live`.
3. The app checks whether the current playback source is local/downloaded/blob-backed.
4. If eligible, the app opens the Voxtral realtime WebSocket.
5. The app creates or reuses a `MediaElementAudioSourceNode` for the current podcast audio element.
6. Audio is routed through Web Audio, connected back to `audioContext.destination`, resampled to 16 kHz, converted to PCM16, base64 encoded, and sent as `input_audio_buffer.append` events.
7. Server `transcription.delta` events update the live caption text.
8. Stop sends `input_audio_buffer.commit` with `final: true`, waits briefly for `transcription.done`, then closes if needed.

Audio pipeline:

```text
PodcastContext audioRef
-> MediaElementAudioSourceNode
-> ScriptProcessorNode or AudioWorklet
-> mono Float32 samples
-> 16 kHz linear resample
-> PCM16
-> base64 input_audio_buffer.append
-> Voxtral realtime WebSocket
-> transcription.delta / transcription.done
-> live caption panel
```

Important Web Audio constraints:

- A media element connected to Web Audio must be connected back to `audioContext.destination`; otherwise playback can become silent.
- A single `HTMLAudioElement` can only have one `MediaElementAudioSourceNode`; the caption controller must create it once and reuse it.
- Capture should be stopped on episode change, player close, provider unmount, and realtime errors.

## State And Ownership

`PodcastContext` owns realtime caption state because normal playback is global and `PlayerBar` can appear on multiple routes.

Proposed state shape:

```ts
liveCaptions: {
  status: "idle" | "connecting" | "listening" | "paused" | "stopping" | "error";
  partialText: string;
  finalText: string;
  error?: string;
  isAvailable: boolean;
}
```

Proposed actions:

```ts
startLiveCaptions(): Promise<void>;
stopLiveCaptions(): Promise<void>;
clearLiveCaptions(): void;
```

Availability:

- First prototype: available only when the resolved podcast audio source is local/downloaded/blob-backed.
- Ineligible sources show a toast such as `Download episode first to use live captions.`
- Remote RSS streams can be added later with a backend streamer or audio proxy.

Playback interactions:

- Pause: keep the caption session open briefly but stop sending audio; show `Paused`.
- Resume: continue sending frames from the current playhead.
- Seek: clear only `partialText`, keep `finalText`, continue from the new position.
- Episode change or stop: close the realtime caption session and reset active state.

## UI

When realtime captions are active, `PlayerBar` renders a caption card above the normal player controls.

The card shows:

- Current status: connecting, listening, paused, stopping, or error.
- The latest partial caption prominently.
- A small recent final-caption trail when available.
- Stop and clear actions.

The first version should stay visually compact and avoid duplicating the intensive transcript UI. It is a live-caption overlay, not a navigable transcript.

## Error Handling

- WebSocket open failure: set status to `error` and show `Realtime caption server unavailable.`
- Audio graph failure: set status to `error` and show `Couldn't capture local playback audio.`
- Ineligible source: do not start; show `Download episode first to use live captions.`
- Server `error` event: display the server message and clean up audio capture.
- Silence or no deltas: keep `listening`; do not treat silence as failure.
- Stop timeout: close the WebSocket if `transcription.done` does not arrive within a short grace period.

## Tests And Verification

Automated tests:

- Unit-test the realtime caption controller state transitions.
- Unit-test Voxtral event parsing and shared protocol helpers if they change.
- Unit-test source eligibility from the resolved podcast audio source.
- Add `PlayerBar` rendering coverage for the `CC Live` action and active caption card.

Manual verification:

1. Start the Voxtral realtime server.
2. Download a podcast episode.
3. Play the episode in normal podcast mode.
4. Enable `CC Live`.
5. Confirm captions update while audio plays.
6. Pause, resume, seek, and stop playback.
7. Confirm the realtime caption session cleans up on episode close.

## Future Extensions

- Add a backend realtime proxy so the browser does not connect directly to Voxtral.
- Support remote RSS streams through a backend audio proxy or server-side audio streamer.
- Persist user-approved realtime captions as draft transcript segments.
- Add provider adapters for OpenAI-compatible realtime transcription services.
