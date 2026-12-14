import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { authService } from "@lumoralingo/api";
import {
  prepareRecentPodcastMedia,
  type PreparedRecentPodcastClip,
  type RecentPodcastClipSaveResult,
} from "../utils/recentPodcastSegment";
import type { RecentPodcastSegment } from "./usePodcastRecentTranscription";

/** A mounted segment owns feedback; the scoped upload queue owns durable work. */
export function useRecentPodcastClipSave(
  segment: RecentPodcastSegment | null,
  enqueue: (
    clip: PreparedRecentPodcastClip,
  ) => Promise<RecentPodcastClipSaveResult>,
) {
  const media = useMemo(() => {
    if (!segment) return null;
    try {
      return prepareRecentPodcastMedia(segment);
    } catch {
      return null;
    }
  }, [segment]);
  const prepared = media?.prepared ?? null;
  const [status, setStatus] = useState<
    "idle" | "saving" | "saved" | "pending" | "error"
  >("idle");
  const owner = useRef<object | null>(null);
  const saving = useRef(false);
  useEffect(() => {
    const token = {};
    owner.current = token;
    saving.current = false;
    setStatus("idle");
    return () => {
      if (owner.current === token) owner.current = null;
    };
  }, [segment?.captureId]);
  const save = useCallback(async () => {
    if (!prepared || saving.current || status === "saved") return;
    const token = owner.current;
    const runtimeCurrent = authService.captureRuntimeGuard();
    const current = () =>
      token !== null && owner.current === token && runtimeCurrent();
    saving.current = true;
    setStatus("saving");
    try {
      const result = await enqueue(prepared);
      if (current()) setStatus(result.status);
    } catch {
      if (current()) setStatus("error");
    } finally {
      if (current()) saving.current = false;
    }
  }, [enqueue, prepared, status]);
  return { prepared, replay: media?.replay ?? null, status, save };
}
