import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { authService } from "@noquitlingo/api";
import {
  notifyContentProgressChanged,
  type LocalAudiobookProgressRecord,
} from "@noquitlingo/shared";
import { audiobookProgressService } from "../../services/AudiobookProgressService";
import { audiobookDownloadService } from "../../services/AudiobookDownloadService";
import { reportMobileActionFailure } from "../../utils/mobileActionFailure";
import type { InlineAudioObservation } from "./useInlineExpoAudioPlayer";

type Identity = {
  bookId: string;
  scopeId: string | null;
  trackIndex: number;
  trackId: string | null;
  mediaRevision: string | null;
};

export function audiobookResumePosition(
  identity: Identity,
  record?: LocalAudiobookProgressRecord | null,
) {
  if (
    !record ||
    record.conflict ||
    record.ownerScope !== identity.scopeId ||
    record.bookId !== identity.bookId ||
    record.origin !== "remote" ||
    record.trackIndex !== identity.trackIndex ||
    record.trackId !== identity.trackId ||
    record.mediaRevision !== identity.mediaRevision
  )
    return 0;
  return Math.max(0, record.positionSeconds);
}

/** Persist observed playback facts; saved acknowledgements never initialize audio. */
export function useAudiobookIntensiveProgress({
  sessionKey,
  bookId,
  scopeId,
  trackIndex,
  trackId,
  mediaRevision,
  initialProgress,
  observationRef,
  isPlaying,
  seek,
  onTrackChange,
}: Identity & {
  sessionKey: string | null;
  initialProgress?: LocalAudiobookProgressRecord | null;
  observationRef: RefObject<InlineAudioObservation | null>;
  isPlaying: boolean;
  seek: (seconds: number) => Promise<boolean>;
  onTrackChange: (index: number) => void;
}) {
  const session = useMemo(
    () => ({
      current: true,
      runtimeCurrent: authService.captureRuntimeGuard(),
    }),
    [sessionKey],
  );
  const [state, setState] = useState({
    sessionKey,
    record: initialProgress ?? null,
  });
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    session.current = true;
    return () => {
      session.current = false;
    };
  }, [session]);
  useEffect(() => {
    setState({ sessionKey, record: initialProgress ?? null });
  }, [initialProgress, sessionKey]);
  const record = state.sessionKey === sessionKey ? state.record : null;

  const checkpoint = useCallback(
    (operation: string) => {
      const observation = observationRef.current;
      if (
        !sessionKey ||
        !scopeId ||
        !bookId ||
        !observation ||
        observation.sessionKey !== sessionKey ||
        (bookId.startsWith("rss-") && (!trackId || !mediaRevision))
      )
        return;
      const { runtimeCurrent } = session;
      if (!runtimeCurrent()) return;
      const publish = (next: LocalAudiobookProgressRecord) => {
        if (session.current && runtimeCurrent())
          setState({ sessionKey, record: next });
      };
      const staged = audiobookProgressService.stage({
        scopeId,
        snapshot: {
          bookId,
          origin: "remote",
          trackIndex,
          trackId,
          mediaRevision,
          positionSeconds: Math.max(0, observation.positionSeconds),
          durationSeconds: Math.max(0, observation.durationSeconds),
          isFinished:
            observation.durationSeconds > 0 &&
            observation.positionSeconds >= observation.durationSeconds - 1,
          lastMode: "intensive",
        },
      });
      void staged
        .then((local) => {
          publish(local);
          if (runtimeCurrent())
            notifyContentProgressChanged({
              sourceType: "audiobook",
              contentId: bookId,
              status: "progress",
              origin: "mobile",
            });
        })
        .catch(() => undefined);
      saveChain.current = saveChain.current
        .catch(() => undefined)
        .then(async () => {
          const local = await staged;
          if (!runtimeCurrent()) return;
          const latest =
            (await audiobookDownloadService.getProgress(
              bookId,
              "remote",
              scopeId,
            )) ?? local;
          if (!runtimeCurrent()) return;
          publish(await audiobookProgressService.sync(latest, runtimeCurrent));
        })
        .catch((error) => {
          if (runtimeCurrent())
            reportMobileActionFailure(error, {
              operation,
              severity: "warning",
            });
        });
    },
    [
      sessionKey,
      scopeId,
      bookId,
      trackIndex,
      trackId,
      mediaRevision,
      observationRef,
      session,
    ],
  );

  useEffect(() => {
    if (!sessionKey || !isPlaying) return;
    const timer = setInterval(
      () => checkpoint("audiobook.intensive.progress.sync"),
      5000,
    );
    return () => clearInterval(timer);
  }, [sessionKey, isPlaying, checkpoint]);
  const previousPlaying = useRef({ sessionKey, isPlaying: false });
  useEffect(() => {
    if (
      previousPlaying.current.sessionKey === sessionKey &&
      previousPlaying.current.isPlaying &&
      !isPlaying
    ) {
      checkpoint("audiobook.intensive.progress.pause_sync");
    }
    previousPlaying.current = { sessionKey, isPlaying };
  }, [sessionKey, isPlaying, checkpoint]);
  // Recording/account lifetime, not duration/status changes, owns this exit save.
  useEffect(
    () => () => checkpoint("audiobook.intensive.progress.exit_sync"),
    [checkpoint],
  );

  const chooseConflict = useCallback(
    async (choice: "device" | "server") => {
      if (!record?.conflict || !scopeId || !sessionKey) return;
      const { runtimeCurrent } = session;
      if (!session.current || !runtimeCurrent()) return;
      const selected = choice === "server" ? record.conflict.server : record;
      const resolved = await audiobookProgressService.resolveConflict({
        record,
        choice,
        scopeId,
      });
      if (!session.current || !runtimeCurrent()) return;
      setState({ sessionKey, record: resolved });
      if (selected.trackIndex === trackIndex)
        await seek(selected.positionSeconds);
      else onTrackChange(selected.trackIndex);
    },
    [record, scopeId, sessionKey, session, trackIndex, seek, onTrackChange],
  );

  return { record, chooseConflict };
}
