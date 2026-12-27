import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { authService } from "@noquitlingo/api";
import { useCacheAdmission } from "@noquitlingo/shared";
import type {
  AudiobookProgressOrigin,
  AudiobookProgressSnapshot,
  LocalAudiobookProgressRecord,
} from "@noquitlingo/shared";
import { getWebClientCache } from "../../lib/webClientCache";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";
import {
  loadAudiobookProgress,
  persistAudiobookProgress,
  resolveAudiobookProgressConflict,
} from "../../utils/audiobookProgressPersistence";

interface Options {
  bookId?: string;
  origin: AudiobookProgressOrigin;
  trackIndex: number;
  trackId: string | null;
  mediaRevision: string | null;
  fallbackPosition: number | undefined;
  audioUrl: string;
  audioRef: RefObject<HTMLAudioElement | null>;
  duration: number;
  loading: boolean;
  seekTo: (seconds: number) => void;
  takeTransportIntent: RefObject<((intent: "play" | "seek") => void) | null>;
}

function resolveMediaSource(url: string): string {
  try {
    return url ? new URL(url, document.baseURI).href : "";
  } catch {
    return "";
  }
}

export function useAudiobookIntensiveProgress({
  bookId,
  origin,
  trackIndex,
  trackId,
  mediaRevision,
  fallbackPosition,
  audioUrl,
  audioRef,
  duration,
  loading,
  seekTo,
  takeTransportIntent,
}: Options) {
  const cache = getWebClientCache();
  const admission = useCacheAdmission(cache);
  const owner = useMemo(() => {
    if (!bookId || !admission.scope) return null;
    const { scope: ownerScope } = admission;
    const runtimeCurrent = authService.captureRuntimeGuard();
    return {
      bookId,
      origin,
      trackIndex,
      ownerScope,
      isCurrent: () =>
        runtimeCurrent() &&
        cache.getAdmission() === admission &&
        authService.getSessionScope() === ownerScope,
      resumeConsumed: false,
      transportTaken: false,
      saveGeneration: 0,
    };
  }, [admission, bookId, cache, origin, trackIndex]);
  const [loaded, setLoaded] = useState<{
    owner: NonNullable<typeof owner>;
    record: LocalAudiobookProgressRecord | null;
  }>();
  const ready = Boolean(owner && loaded?.owner === owner);
  const record = ready ? (loaded?.record ?? null) : null;

  useEffect(() => {
    if (!owner?.isCurrent()) return;
    const controller = new AbortController();
    const generation = owner.saveGeneration;
    const publish = (record: LocalAudiobookProgressRecord | null) => {
      if (
        !controller.signal.aborted &&
        owner.isCurrent() &&
        owner.saveGeneration === generation
      )
        setLoaded({ owner, record });
    };
    void loadAudiobookProgress({
      ownerScope: owner.ownerScope,
      bookId: owner.bookId,
      origin: owner.origin,
      signal: controller.signal,
      onPendingLocal: publish,
    }).then(publish, (error: unknown) => {
      if (controller.signal.aborted || !owner.isCurrent()) return;
      reportWebActionFailure(error, {
        operation: "unified_player.audiobook_progress.load",
        severity: "warning",
      });
      publish(null);
    });
    return () => controller.abort();
  }, [owner]);

  const expectedSrc = owner ? resolveMediaSource(audioUrl) : "";
  const getReadyAudio = useCallback(() => {
    const audio = audioRef.current;
    return audio &&
      expectedSrc &&
      audio.src === expectedSrc &&
      audio.readyState > 0 &&
      Number.isFinite(audio.duration) &&
      audio.duration > 0
      ? audio
      : null;
  }, [audioRef, expectedSrc]);
  const matchesTrack = useCallback(
    (snapshot: AudiobookProgressSnapshot) =>
      snapshot.trackId && trackId
        ? snapshot.trackId === trackId
        : !bookId?.startsWith("rss-") && snapshot.trackIndex === trackIndex,
    [bookId, trackId, trackIndex],
  );

  useEffect(() => {
    if (
      !owner?.isCurrent() ||
      owner.resumeConsumed ||
      !ready ||
      !duration ||
      loading
    )
      return;
    const audio = getReadyAudio();
    if (!audio || !audio.paused) return;
    owner.resumeConsumed = true;
    if (record?.conflict) return;
    const position = record
      ? matchesTrack(record)
        ? record.positionSeconds
        : 0
      : (fallbackPosition ?? 0);
    if (position > 1 && position < audio.duration - 1) seekTo(position);
  }, [
    duration,
    fallbackPosition,
    getReadyAudio,
    loading,
    matchesTrack,
    owner,
    ready,
    record,
    seekTo,
  ]);

  const pauseCheckpoint = useRef<(() => void) | null>(null);
  // Layout cleanup samples the old media element before useAudioPlayer's
  // passive cleanup can reset its source and cursor.
  useLayoutEffect(() => {
    if (!owner || !expectedSrc) return;
    let active = true;
    let lastSave: number | undefined;
    const checkpoint = (kind: "pause" | "periodic" | "exit") => {
      if (!owner.isCurrent() || !owner.transportTaken) return;
      if (owner.bookId.startsWith("rss-") && (!trackId || !mediaRevision))
        return;
      const audio = getReadyAudio();
      if (!audio || (kind === "periodic" && audio.paused)) return;
      const position = audio.currentTime;
      if (!Number.isFinite(position) || position <= 0 || position === lastSave)
        return;
      lastSave = position;
      const generation = ++owner.saveGeneration;
      void persistAudiobookProgress({
        ownerScope: owner.ownerScope,
        snapshot: {
          bookId: owner.bookId,
          origin: owner.origin,
          trackIndex: owner.trackIndex,
          trackId,
          mediaRevision,
          positionSeconds: position,
          durationSeconds: audio.duration,
          isFinished: false,
          lastMode: "intensive",
        },
      })
        .then((record) => {
          if (
            active &&
            owner.isCurrent() &&
            owner.saveGeneration === generation
          )
            setLoaded({ owner, record });
        })
        .catch((error: unknown) => {
          if (lastSave === position) lastSave = undefined;
          reportWebActionFailure(error, {
            operation: `unified_player.audiobook_progress.${kind}`,
            severity: "warning",
          });
        });
    };
    takeTransportIntent.current = (intent) => {
      owner.transportTaken = true;
      owner.resumeConsumed = true;
      if (intent === "seek" && getReadyAudio()?.paused) checkpoint("pause");
    };
    const timer = window.setInterval(() => checkpoint("periodic"), 5_000);
    // useAudioPlayer owns media construction; on first mount it happens in a
    // passive effect, so bind pause in an effect below via this callback ref.
    pauseCheckpoint.current = () => checkpoint("pause");
    return () => {
      active = false;
      window.clearInterval(timer);
      takeTransportIntent.current = null;
      pauseCheckpoint.current = null;
      checkpoint("exit");
    };
  }, [
    expectedSrc,
    getReadyAudio,
    mediaRevision,
    owner,
    takeTransportIntent,
    trackId,
  ]);

  useEffect(() => {
    if (!owner || !expectedSrc) return;
    const audio = audioRef.current;
    const onPause = () => pauseCheckpoint.current?.();
    audio?.addEventListener("pause", onPause);
    return () => audio?.removeEventListener("pause", onPause);
  }, [audioRef, expectedSrc, owner]);

  const chooseConflict = useCallback(
    async (choice: "device" | "server") => {
      const transport = takeTransportIntent.current;
      if (!record?.conflict || !owner?.isCurrent() || !transport) return;
      const generation = ++owner.saveGeneration;
      const resolved = await resolveAudiobookProgressConflict({
        record,
        choice,
      });
      if (
        !owner.isCurrent() ||
        takeTransportIntent.current !== transport ||
        owner.saveGeneration !== generation
      )
        return;
      setLoaded({ owner, record: resolved });
      const selected = choice === "server" ? record.conflict.server : resolved;
      owner.resumeConsumed = true;
      if (getReadyAudio()?.paused && matchesTrack(selected))
        seekTo(selected.positionSeconds);
    },
    [getReadyAudio, matchesTrack, owner, record, seekTo, takeTransportIntent],
  );

  return { record, chooseConflict };
}
