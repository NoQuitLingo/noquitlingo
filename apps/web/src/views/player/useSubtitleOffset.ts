import { useCallback, useEffect, useState } from "react";

export const SUBTITLE_OFFSET_STEP_SECONDS = 0.5;
const SUBTITLE_OFFSET_MAX_SECONDS = 30;

const getSubtitleOffsetStorageKey = (
  sourceType: string | undefined,
  contentId: string | undefined,
) => {
  if (!sourceType || !contentId) return null;
  if (sourceType !== "podcast" && sourceType !== "audiobook") return null;
  return `subtitle-offset:${sourceType}:${contentId}`;
};

const clampSubtitleOffset = (seconds: number): number => {
  const clamped = Math.max(
    -SUBTITLE_OFFSET_MAX_SECONDS,
    Math.min(SUBTITLE_OFFSET_MAX_SECONDS, seconds),
  );
  return Math.round(clamped * 10) / 10;
};

export const formatSubtitleOffset = (seconds: number): string => {
  const sign = seconds >= 0 ? "+" : "-";
  return `${sign}${Math.abs(seconds).toFixed(1)}s`;
};

export const clearStoredSubtitleOffset = (
  sourceType: string | undefined,
  contentId: string | undefined,
): void => {
  const storageKey = getSubtitleOffsetStorageKey(sourceType, contentId);
  if (!storageKey) return;
  try {
    localStorage.removeItem(storageKey);
  } catch {
    // Ignore storage failures; repaired audio remains the playback authority.
  }
};

interface UseSubtitleOffsetParams {
  sourceType: string | undefined;
  contentId: string | undefined;
}

export const useSubtitleOffset = ({
  sourceType,
  contentId,
}: UseSubtitleOffsetParams) => {
  const [subtitleOffsetSeconds, setSubtitleOffsetSeconds] = useState(() => {
    const storageKey = getSubtitleOffsetStorageKey(sourceType, contentId);
    if (!storageKey) return 0;
    try {
      const raw = localStorage.getItem(storageKey);
      const parsed = Number(raw);
      return Number.isFinite(parsed) ? clampSubtitleOffset(parsed) : 0;
    } catch {
      return 0;
    }
  });

  useEffect(() => {
    const storageKey = getSubtitleOffsetStorageKey(sourceType, contentId);
    if (!storageKey) return;

    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return;
      const parsed = Number(raw);
      if (!Number.isFinite(parsed)) return;
      setSubtitleOffsetSeconds(clampSubtitleOffset(parsed));
    } catch {}
  }, [sourceType, contentId]);

  useEffect(() => {
    const storageKey = getSubtitleOffsetStorageKey(sourceType, contentId);
    if (!storageKey) return;
    try {
      localStorage.setItem(storageKey, String(subtitleOffsetSeconds));
    } catch {
      // Ignore storage write failures.
    }
  }, [sourceType, contentId, subtitleOffsetSeconds]);

  const adjustSubtitleOffset = useCallback((deltaSeconds: number) => {
    setSubtitleOffsetSeconds((prev) =>
      clampSubtitleOffset(prev + deltaSeconds),
    );
  }, []);

  const resetSubtitleOffset = useCallback(() => {
    setSubtitleOffsetSeconds(0);
  }, []);

  return {
    subtitleOffsetSeconds,
    adjustSubtitleOffset,
    resetSubtitleOffset,
  };
};
