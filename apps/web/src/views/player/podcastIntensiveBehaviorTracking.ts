import { useCallback, useEffect, useRef } from "react";
import {
  trackEvent,
  type AnalyticsTrackPayload,
} from "../../utils/analyticsTracker";

export const PODCAST_INTENSIVE_CONTROL_EVENT_NAME = "podcast_intensive_control";
export const PODCAST_INTENSIVE_CONTROL_EVENT_VERSION = 1;
export const PODCAST_SEEK_BURST_WINDOW_MS = 650;
const MAX_ANALYTICS_TEXT_LENGTH = 240;

export type PodcastIntensiveControlAction =
  | "pause"
  | "resume"
  | "seek_backward"
  | "seek_forward"
  | "sentence_prev"
  | "sentence_next"
  | "replay_start"
  | "quick_jump_lookup"
  | "lookup"
  | "mark_unclear"
  | "save_sentence"
  | "playback_rate"
  | "subtitle_offset";

export type PodcastIntensiveInputMethod =
  "keyboard" | "pointer" | "button" | "touch" | "programmatic";

type AnalyticsSource = NonNullable<AnalyticsTrackPayload["source"]>;

export interface PodcastIntensiveControlPayloadInput {
  action: PodcastIntensiveControlAction;
  contentId?: string | number | null;
  sessionId?: string | number | null;
  source?: AnalyticsSource;
  positionSeconds?: number | null;
  attributes?: Record<string, unknown>;
}

export interface PodcastSeekBurstInput {
  action: Extract<
    PodcastIntensiveControlAction,
    "seek_backward" | "seek_forward"
  >;
  key: string;
  keymapMode?: string;
  inputMethod?: PodcastIntensiveInputMethod;
  fromPositionSeconds: number;
  toPositionSeconds: number;
  deltaSeconds: number;
  nowMs?: number;
}

export interface PodcastSeekBurst {
  action: Extract<
    PodcastIntensiveControlAction,
    "seek_backward" | "seek_forward"
  >;
  key: string;
  keymapMode?: string;
  inputMethod: PodcastIntensiveInputMethod;
  fromPositionSeconds: number;
  toPositionSeconds: number;
  deltaSeconds: number;
  repeatCount: number;
  lastAtMs: number;
}

interface UsePodcastIntensiveBehaviorTrackingParams {
  sourceType: string | undefined;
  contentId?: string | number | null;
  sessionId?: string | number | null;
  source: AnalyticsSource;
  keymapMode?: string;
}

const finiteNumberOrNull = (value: unknown): number | null => {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
};

export function roundAnalyticsSeconds(value: unknown): number | undefined {
  const numeric = finiteNumberOrNull(value);
  if (numeric == null) return undefined;
  return Math.round(Math.max(0, numeric) * 1000) / 1000;
}

const roundSignedSeconds = (value: unknown): number | undefined => {
  const numeric = finiteNumberOrNull(value);
  if (numeric == null) return undefined;
  return Math.round(numeric * 1000) / 1000;
};

export function classifyPodcastSeekAction(
  deltaSeconds: number,
): Extract<PodcastIntensiveControlAction, "seek_backward" | "seek_forward"> {
  return deltaSeconds < 0 ? "seek_backward" : "seek_forward";
}

export function truncateAnalyticsText(value: string): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= MAX_ANALYTICS_TEXT_LENGTH) {
    return normalized;
  }
  return normalized.slice(0, MAX_ANALYTICS_TEXT_LENGTH);
}

function normalizeAttributeValue(value: unknown): unknown {
  if (value == null) return undefined;
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === "string") {
    const trimmed = truncateAnalyticsText(value);
    return trimmed || undefined;
  }
  if (typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    const normalized = value
      .map(normalizeAttributeValue)
      .filter((item) => item !== undefined);
    return normalized.length ? normalized : undefined;
  }
  if (typeof value === "object") {
    const normalized: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(
      value as Record<string, unknown>,
    )) {
      const normalizedNested = normalizeAttributeValue(nested);
      if (normalizedNested !== undefined) {
        normalized[key] = normalizedNested;
      }
    }
    return Object.keys(normalized).length ? normalized : undefined;
  }
  return undefined;
}

function normalizeAttributes(
  attributes?: Record<string, unknown>,
): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(attributes || {})) {
    const normalizedValue = normalizeAttributeValue(value);
    if (normalizedValue !== undefined) {
      normalized[key] = normalizedValue;
    }
  }
  return normalized;
}

export function buildPodcastIntensiveControlPayload({
  action,
  contentId,
  sessionId,
  source = "web",
  positionSeconds,
  attributes,
}: PodcastIntensiveControlPayloadInput): AnalyticsTrackPayload | null {
  if (contentId == null || String(contentId).trim() === "") {
    return null;
  }

  const normalizedAttributes = normalizeAttributes(attributes);
  const normalizedPosition = roundAnalyticsSeconds(positionSeconds);

  return {
    event_name: PODCAST_INTENSIVE_CONTROL_EVENT_NAME,
    event_version: PODCAST_INTENSIVE_CONTROL_EVENT_VERSION,
    module: "podcast",
    action,
    source,
    source_type: "podcast",
    content_id: String(contentId),
    session_id:
      sessionId == null || String(sessionId).trim() === ""
        ? undefined
        : String(sessionId),
    position_seconds: normalizedPosition,
    attributes: normalizedAttributes,
  };
}

export function mergePodcastSeekBurst(
  current: PodcastSeekBurst | null,
  input: PodcastSeekBurstInput,
  windowMs = PODCAST_SEEK_BURST_WINDOW_MS,
): { flush: PodcastSeekBurst | null; next: PodcastSeekBurst } {
  const nowMs = input.nowMs ?? Date.now();
  const next: PodcastSeekBurst = {
    action: input.action,
    key: input.key,
    keymapMode: input.keymapMode,
    inputMethod: input.inputMethod || "keyboard",
    fromPositionSeconds: input.fromPositionSeconds,
    toPositionSeconds: input.toPositionSeconds,
    deltaSeconds: input.deltaSeconds,
    repeatCount: 1,
    lastAtMs: nowMs,
  };

  if (
    !current ||
    current.action !== input.action ||
    current.key !== input.key ||
    nowMs - current.lastAtMs > windowMs
  ) {
    return { flush: current, next };
  }

  return {
    flush: null,
    next: {
      ...current,
      toPositionSeconds: input.toPositionSeconds,
      deltaSeconds: roundSignedSeconds(
        current.deltaSeconds + input.deltaSeconds,
      ) as number,
      repeatCount: current.repeatCount + 1,
      lastAtMs: nowMs,
    },
  };
}

export function seekBurstToControlInput(
  burst: PodcastSeekBurst,
): Pick<
  PodcastIntensiveControlPayloadInput,
  "action" | "positionSeconds" | "attributes"
> {
  const fromPosition = roundAnalyticsSeconds(burst.fromPositionSeconds);
  const toPosition = roundAnalyticsSeconds(burst.toPositionSeconds);
  return {
    action: burst.action,
    positionSeconds: toPosition,
    attributes: {
      input_method: burst.inputMethod,
      key: burst.key,
      keymap_mode: burst.keymapMode,
      from_position_seconds: fromPosition,
      to_position_seconds: toPosition,
      delta_seconds: roundSignedSeconds(burst.deltaSeconds),
      repeat_count: burst.repeatCount,
    },
  };
}

export function usePodcastIntensiveBehaviorTracking({
  sourceType,
  contentId,
  sessionId,
  source,
  keymapMode,
}: UsePodcastIntensiveBehaviorTrackingParams) {
  const seekBurstRef = useRef<PodcastSeekBurst | null>(null);
  const seekBurstTimerRef = useRef<number | null>(null);
  const contextRef = useRef({
    sourceType,
    contentId,
    sessionId,
    source,
  });

  useEffect(() => {
    contextRef.current = {
      sourceType,
      contentId,
      sessionId,
      source,
    };
  }, [contentId, sessionId, source, sourceType]);

  const trackControl = useCallback(
    (
      input: Omit<
        PodcastIntensiveControlPayloadInput,
        "contentId" | "sessionId" | "source"
      >,
    ) => {
      const context = contextRef.current;
      if (context.sourceType !== "podcast") return;
      const payload = buildPodcastIntensiveControlPayload({
        ...input,
        contentId: context.contentId,
        sessionId: context.sessionId,
        source: context.source,
      });
      if (!payload) return;
      trackEvent(payload);
    },
    [],
  );

  const clearSeekBurstTimer = useCallback(() => {
    if (seekBurstTimerRef.current == null) return;
    window.clearTimeout(seekBurstTimerRef.current);
    seekBurstTimerRef.current = null;
  }, []);

  const flushPendingSeekBurst = useCallback(() => {
    clearSeekBurstTimer();
    const pending = seekBurstRef.current;
    seekBurstRef.current = null;
    if (!pending) return;
    trackControl(seekBurstToControlInput(pending));
  }, [clearSeekBurstTimer, trackControl]);

  const trackKeyboardSeek = useCallback(
    (input: Omit<PodcastSeekBurstInput, "keymapMode" | "inputMethod">) => {
      const merged = mergePodcastSeekBurst(seekBurstRef.current, {
        ...input,
        inputMethod: "keyboard",
        keymapMode,
      });
      if (merged.flush) {
        trackControl(seekBurstToControlInput(merged.flush));
      }
      seekBurstRef.current = merged.next;
      clearSeekBurstTimer();
      seekBurstTimerRef.current = window.setTimeout(
        flushPendingSeekBurst,
        PODCAST_SEEK_BURST_WINDOW_MS,
      );
    },
    [clearSeekBurstTimer, flushPendingSeekBurst, keymapMode, trackControl],
  );

  useEffect(() => flushPendingSeekBurst, [flushPendingSeekBurst]);

  return {
    trackControl,
    trackKeyboardSeek,
    flushPendingSeekBurst,
  };
}
