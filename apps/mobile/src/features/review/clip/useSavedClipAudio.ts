import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useIsFocused } from "expo-router";
import { useSeekTapSequence } from "@lumoralingo/shared/seek-tap-sequence";
import {
  createAudioPlayer,
  type AudioPlayer,
  type AudioStatus,
} from "expo-audio";
import {
  authService,
  getLocalPodcastClipAccess,
  type PodcastReviewClipResponse,
} from "@lumoralingo/api";
import {
  mobileAudioOwnership,
  type MobileAudioOwnershipLease,
} from "../../../services/MobileAudioOwnership";

// Seconds are relative to the admitted clip, never the source episode.
const baseNudgeSeconds = 0.5;
const baseNudgeTapCount = 3;
export const minClipLoopSeconds = 0.25;
// Allow for native millisecond truncation when comparing two marker positions.
const markerSeekSlack = 0.002;
export type ClipLoop =
  | { stage: "off" | "setA" }
  | { stage: "setB"; a: number }
  | { stage: "active"; a: number; b: number };
export type ClipMemory = {
  loop: ClipLoop;
  position: number;
  rate: number;
  reader: boolean;
};
export const newClipMemory = (): ClipMemory => ({
  loop: { stage: "off" },
  position: 0,
  rate: 1,
  reader: false,
});

export function useSavedClipAudio(
  clip: PodcastReviewClipResponse,
  memory: ClipMemory,
  onReplay: () => void,
) {
  const focused = useIsFocused();
  const [active, setActive] = useState(AppState.currentState === "active");
  useEffect(() => {
    const sub = AppState.addEventListener("change", (v) =>
      setActive(v === "active"),
    );
    return () => sub.remove();
  }, []);
  const { id, asset_id, asset_sha256, duration_seconds: duration } = clip;
  const {
    takeDelta,
    backwardSeconds,
    forwardSeconds,
    reset: resetNudges,
  } = useSeekTapSequence(
    focused && active ? id : null,
    baseNudgeSeconds,
    baseNudgeTapCount,
  );
  const player = useRef<AudioPlayer | null>(null),
    command = useRef(0),
    inSeek = useRef<{ op: number; to: number } | null>(null),
    wantsPlay = useRef(false),
    ended = useRef(false);
  const lease = useRef<MobileAudioOwnershipLease | null>(null);
  const admitted = useRef<() => boolean>(() => false);
  const [attempt, setAttempt] = useState(0);
  const [loop, setLoopState] = useState(memory.loop);
  const reportReplay = useRef(onReplay);
  reportReplay.current = onReplay;
  const [peaks, setPeaks] = useState<Uint8Array | null>(null);
  const [frame, setFrame] = useState({
    ready: false,
    playing: false,
    error: false,
    position: memory.position,
  });
  const fail = () =>
    setFrame((old) => ({ ...old, error: true, ready: false, playing: false }));
  useEffect(() => {
    setPeaks(null);
    if (!focused || !active) return;
    let live = true,
      failed = false,
      restoring = false,
      restored = false;
    const guard = authService.captureLocalAdmissionGuard(),
      current = () => live && guard() && !failed;
    admitted.current = current;
    let physical: AudioPlayer | null = null,
      release: (() => void) | undefined,
      sub: { remove(): void } | undefined;
    const initial = Math.max(0, Math.min(memory.position, duration));
    ended.current = initial >= duration && duration > 0;
    setFrame({ ready: false, playing: false, error: false, position: initial });
    const close = () => {
      ++command.current;
      wantsPlay.current = false;
      inSeek.current = null;
      sub?.remove();
      sub = undefined;
      if (physical) {
        if (player.current === physical) player.current = null;
        try {
          physical.pause();
          if (restored && !restoring && !ended.current && !failed)
            memory.position = Math.max(
              0,
              Math.min(physical.currentTime, duration),
            );
        } catch {
          /* Native ownership may already be retired. */
        }
        try {
          physical.remove();
        } catch {
          /* Already detached. */
        }
        physical = null;
      }
      lease.current?.release();
      lease.current = null;
      release?.();
      release = undefined;
    };
    const failedLoad = () => {
      if (!current()) return;
      failed = true;
      clearTimeout(timeout);
      close();
      fail();
    };
    const timeout = setTimeout(failedLoad, 15000);
    const open = async () => {
      const local = getLocalPodcastClipAccess();
      if (!local) throw Error("clip_audio_not_admitted");
      const media = await local.audio({ asset_id, asset_sha256 });
      if (!current()) {
        media.release();
        return;
      }
      release = () => media.release();
      const p = createAudioPlayer({ uri: media.uri }, { updateInterval: 50 });
      physical = p;
      player.current = p;
      const update = (s: AudioStatus) => {
        if (!current() || restoring) return;
        if (s.error || s.playbackState === "error") {
          failedLoad();
          return;
        }
        if (!s.isLoaded) return;
        if (!restored) {
          restored = true;
          p.setPlaybackRate(memory.rate);
          if (initial > 0) {
            restoring = true;
            void p
              .seekTo(initial)
              .then(() => {
                if (!current()) return;
                restoring = false;
                clearTimeout(timeout);
                setFrame({
                  ready: true,
                  playing: false,
                  position: initial,
                  error: false,
                });
              })
              .catch(failedLoad);
            return;
          }
        }
        clearTimeout(timeout);
        if (inSeek.current !== null) return;
        const range = memory.loop;
        if (
          range.stage === "active" &&
          wantsPlay.current &&
          lease.current?.isCurrent() &&
          (s.didJustFinish || (s.playing && s.currentTime >= range.b))
        ) {
          const op = ++command.current;
          inSeek.current = { op, to: range.a };
          ended.current = false;
          void p
            .seekTo(range.a, 0, 0)
            .then(() => {
              if (
                !current() ||
                op !== command.current ||
                !wantsPlay.current ||
                !lease.current?.isCurrent()
              )
                return;
              memory.position = range.a;
              setFrame({
                ready: true,
                playing: true,
                error: false,
                position: range.a,
              });
              if (!p.playing) p.play();
              if (memory.loop === range) reportReplay.current();
            })
            .catch(() => {
              if (current() && op === command.current) failedLoad();
            })
            .finally(() => {
              if (inSeek.current?.op === op) inSeek.current = null;
            });
          return;
        }
        if (s.didJustFinish) {
          ended.current = true;
          wantsPlay.current = false;
          p.pause();
        }
        const position = ended.current
          ? duration
          : Math.max(0, Math.min(s.currentTime, duration));
        memory.position = position;
        setFrame({
          ready: true,
          playing: !ended.current && s.playing,
          error: false,
          position,
        });
      };
      sub = p.addListener("playbackStatusUpdate", update);
      update(p.currentStatus);
      if (current() && media.waveform) {
        // Use the same admitted lease. Preparing the envelope never gates Play.
        void media
          .waveform()
          .then((values) => {
            if (current()) setPeaks(values);
          })
          .catch(() => undefined);
      }
    };
    void open().catch(failedLoad);
    return () => {
      live = false;
      clearTimeout(timeout);
      close();
    };
  }, [id, asset_id, asset_sha256, duration, memory, focused, active, attempt]);

  function pause() {
    resetNudges();
    command.current++;
    inSeek.current = null;
    wantsPlay.current = false;
    const p = player.current;
    if (p) {
      p.pause();
      if (!ended.current && frame.ready)
        memory.position = Math.min(duration, Math.max(0, p.currentTime));
    }
  }
  async function move(
    to: number | null,
    intent: "play" | "resume" | "paused",
    source?: "step" | "replay" | "loop",
  ) {
    const p = player.current;
    if (!p || !frame.ready || !admitted.current()) return;
    // A drag that began playing may resume after the clip ends naturally,
    // but must never reclaim audio from a different owner.
    if (intent === "resume" && !lease.current?.isCurrent()) return;
    const op = ++command.current;
    inSeek.current = null;
    wantsPlay.current = intent !== "paused";
    const current = () =>
      op === command.current && player.current === p && admitted.current();
    try {
      if (intent === "play" && !lease.current?.isCurrent()) {
        const stop = () => {
          if (player.current === p) pause();
        };
        const granted = await mobileAudioOwnership.claim({
          kind: "podcast-review",
          ownerId: `clip:${id}`,
          stop,
          pause: stop,
        });
        if (!current() || !granted.isCurrent()) {
          granted.release();
          return;
        }
        lease.current = granted;
      }
      if (intent === "paused" && p.playing) p.pause();
      if (to !== null) {
        const target = Math.max(0, Math.min(to, duration));
        ended.current = false;
        inSeek.current = { op, to: target };
        // AVPlayer's default tolerance is unbounded; steps and loop starts must be exact.
        if (source === "step" || source === "loop")
          await p.seekTo(target, 0, 0);
        else await p.seekTo(target);
        if (!current()) return;
        inSeek.current = null;
        ended.current = target >= duration;
        memory.position = target;
        setFrame((old) => ({
          ...old,
          position: target,
          playing: intent === "paused" ? false : old.playing,
        }));
      }
      if (intent !== "paused" && lease.current?.isCurrent()) {
        p.setPlaybackRate(memory.rate);
        p.play();
        if (source === "replay") onReplay();
      }
    } catch {
      if (current()) {
        pause();
        fail();
      }
    }
  }
  function updateLoop(next: ClipLoop) {
    memory.loop = next;
    setLoopState(next);
  }
  function closeLoop() {
    // Only release the repeat boundary. Do not seek, pause, or start playback.
    updateLoop({ stage: "off" });
  }
  function clearIfOutside(to: number) {
    const range = memory.loop;
    if (range.stage === "active" && (to < range.a || to > range.b)) closeLoop();
  }
  function seek(to: number, resume = frame.playing, source?: "step") {
    if (source !== "step") resetNudges();
    clearIfOutside(to);
    return move(to, resume ? "resume" : "paused", source);
  }
  function playhead(p: AudioPlayer) {
    // A tap immediately after a nudge uses its target, not a stale native tick.
    return Math.max(
      0,
      Math.min(
        duration,
        inSeek.current?.to ??
          (wantsPlay.current ? p.currentTime : memory.position),
      ),
    );
  }
  function nudge(sign: -1 | 1) {
    const p = player.current;
    if (!p || !frame.ready || !admitted.current()) return;
    const from = playhead(p);
    if ((sign < 0 && from <= 0) || (sign > 0 && from >= duration)) return;
    const to = Math.max(0, Math.min(duration, from + takeDelta(sign)));
    return seek(to, wantsPlay.current && to < duration, "step");
  }
  // The flag picks the live playhead; a waveform tap supplies an explicit clip time.
  async function activateLoopOrSeek(waveTime?: number) {
    resetNudges();
    const range = memory.loop;
    if (
      waveTime !== undefined &&
      (range.stage === "off" || range.stage === "active")
    ) {
      clearIfOutside(waveTime);
      return move(waveTime, "play");
    }
    if (range.stage === "active") return closeLoop();
    const p = player.current;
    if (!p || !frame.ready || !admitted.current()) return;
    const at =
      waveTime === undefined
        ? playhead(p)
        : Math.max(0, Math.min(duration, waveTime));
    switch (range.stage) {
      case "off":
        updateLoop({ stage: "setA" });
        return;
      case "setA": {
        const latest = duration - minClipLoopSeconds;
        if (at > latest + markerSeekSlack) return "tooLateForA" as const;
        const a = Math.min(at, latest);
        updateLoop({ stage: "setB", a });
        if (waveTime !== undefined)
          return move(a, wantsPlay.current ? "resume" : "paused", "loop");
        return;
      }
      case "setB": {
        const earliest = range.a + minClipLoopSeconds;
        if (at < earliest - markerSeekSlack) return "tooEarlyForB" as const;
        // Snap the rounding discrepancy, never store a too-short loop.
        const b = Math.min(duration, Math.max(at, earliest));
        updateLoop({ stage: "active", a: range.a, b });
        // Setting B explicitly starts playback, even if A and B were marked while paused.
        return move(range.a, "play", "loop");
      }
    }
  }
  function play(replay = false) {
    const p = player.current;
    if (!p) return;
    if (!replay && (p.playing || wantsPlay.current)) return pause();
    resetNudges();
    const range = memory.loop;
    if (
      range.stage === "active" &&
      (replay || p.currentTime < range.a || p.currentTime >= range.b)
    )
      return move(range.a, "play", replay ? "replay" : undefined);
    const again = replay || ended.current || p.currentTime >= duration - 0.035;
    return move(again ? 0 : null, "play", again ? "replay" : undefined);
  }
  function setRate(rate: number) {
    memory.rate = rate;
    player.current?.setPlaybackRate(rate);
  }
  return {
    frame,
    peaks,
    play,
    loop,
    activateLoopOrSeek,
    closeLoop,
    seek,
    nudge,
    backwardSeconds,
    forwardSeconds,
    pause,
    setRate,
    retry: () => setAttempt((n) => n + 1),
  };
}
