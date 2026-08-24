export {
  clearLearningContextForTest,
  getLearningContextDebugStatsForTestOrDev,
  getLearningContextSnapshot,
  removeLearningContextSource,
  serializeLearningContextForAI,
  subscribeLearningContext,
  upsertLearningContextSource,
  useLearningContextSnapshot,
  useLearningContextSource,
} from "@lumoralingo/shared";
import {
  clearLearningContextForTest,
  emitLearningContextEvent as emitStructuredLearningContextEvent,
  type ContextEventV1,
  type ContextEventTypeV1,
} from "@lumoralingo/shared";

export type LearningContextRangeKind = "sentence" | "page" | "timestamp";

export interface LearningContextRange {
  kind: LearningContextRangeKind;
  start: number;
  end?: number;
}

export interface LearningContextEvent {
  signature: ContextEventTypeV1;
  module: string;
  sourceType?: string;
  contentId?: string;
  contentTitle?: string;
  range?: LearningContextRange;
  durationMs?: number;
  term?: string;
  occurredAt?: string;
  attributes?: Record<string, unknown>;
}

export interface LearningContextEntry {
  event: LearningContextEvent;
  message: string;
  occurredAt: string;
}

export interface LearningContextSnapshot {
  current: LearningContextEntry | null;
  recent: LearningContextEntry[];
}

type LearningContextListener = (entry: LearningContextEntry) => void;

const MAX_RECENT_CONTEXT_ENTRIES = 20;
const listeners = new Set<LearningContextListener>();
let currentEntry: LearningContextEntry | null = null;
let recentEntries: LearningContextEntry[] = [];

function formatModule(moduleName: string): string {
  const normalized = moduleName.trim();
  if (!normalized) return "Learning";
  if (normalized.toLowerCase() === "reading") return "Reading";
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

function formatTitle(title?: string): string {
  const normalized = title?.trim();
  return normalized ? `《${normalized}》` : "";
}

function formatRange(range?: LearningContextRange): string {
  if (!range || !Number.isFinite(range.start)) return "当前位置";

  const start = Math.max(0, Math.floor(range.start));
  const end = Number.isFinite(range.end)
    ? Math.max(0, Math.floor(range.end!))
    : start;
  const orderedStart = Math.min(start, end);
  const orderedEnd = Math.max(start, end);
  const suffix =
    orderedStart === orderedEnd
      ? String(orderedStart)
      : `${orderedStart}-${orderedEnd}`;

  if (range.kind === "page") return `第 ${suffix} 页`;
  if (range.kind === "timestamp") return `${suffix} 秒附近`;
  return `第 ${suffix} 句`;
}

function formatDurationSeconds(durationMs?: number): number {
  if (!Number.isFinite(durationMs)) return 0;
  return Math.max(0, Math.round((durationMs || 0) / 1000));
}

export function mapLearningContextToText(event: LearningContextEvent): string {
  const moduleName = formatModule(event.module);
  const title = formatTitle(event.contentTitle);
  const range = formatRange(event.range);

  if (event.signature === "reading.visible_range.v1") {
    return `[LearningContext] ${moduleName}: 用户当前视线范围移动到${title}${range}。`;
  }

  if (event.signature === "reading.linger.v1") {
    const seconds = formatDurationSeconds(event.durationMs);
    return `[LearningContext] ${moduleName}: 用户在${title}${range}停留了 ${seconds} 秒，可能正在仔细理解当前段落。`;
  }

  if (event.signature === "reading.lookup.v1") {
    const term = event.term?.trim() || "某个词/短语";
    return `[LearningContext] ${moduleName}: 用户在${title}${range}查询了 "${term}"。`;
  }

  return `[LearningContext] ${moduleName}: ${event.signature}`;
}

export function subscribeLearningContextEvents(
  listener: LearningContextListener,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function emitLearningContextEvent(event: ContextEventV1): ContextEventV1;
export function emitLearningContextEvent(
  event: LearningContextEvent,
): LearningContextEntry;
export function emitLearningContextEvent(
  event: LearningContextEvent | ContextEventV1,
): LearningContextEntry | ContextEventV1 {
  if ("type" in event) {
    emitStructuredLearningContextEvent(event);
    return event;
  }

  const occurredAt = event.occurredAt || new Date().toISOString();
  const normalizedEvent: LearningContextEvent = {
    ...event,
    occurredAt,
  };
  const entry: LearningContextEntry = {
    event: normalizedEvent,
    message: mapLearningContextToText(normalizedEvent),
    occurredAt,
  };

  currentEntry = entry;
  recentEntries = [entry, ...recentEntries].slice(
    0,
    MAX_RECENT_CONTEXT_ENTRIES,
  );

  emitStructuredLearningContextEvent({
    type: normalizedEvent.signature,
    domain: normalizedEvent.module.trim().toLowerCase() || "unknown",
    sourceId:
      getStructuredSurfaceId(normalizedEvent) ||
      `web:${normalizedEvent.module.trim().toLowerCase() || "unknown"}`,
    surfaceId: getStructuredSurfaceId(normalizedEvent),
    resource: getStructuredResource(normalizedEvent),
    payload: {
      module: normalizedEvent.module,
      sourceType: normalizedEvent.sourceType,
      contentId: normalizedEvent.contentId,
      contentTitle: normalizedEvent.contentTitle,
      range: normalizedEvent.range,
      durationMs: normalizedEvent.durationMs,
      term: normalizedEvent.term,
      attributes: normalizedEvent.attributes,
    },
    observedAt: occurredAt,
  });

  console.info(entry.message, normalizedEvent);
  for (const listener of Array.from(listeners)) {
    listener(entry);
  }

  return entry;
}

export function getCurrentLearningContext(): LearningContextSnapshot {
  return {
    current: currentEntry,
    recent: [...recentEntries],
  };
}

export function clearLearningContext(): void {
  currentEntry = null;
  recentEntries = [];
  listeners.clear();
  clearLearningContextForTest();
}

function getStructuredSurfaceId(
  event: LearningContextEvent,
): string | undefined {
  if (event.signature.startsWith("reading.")) return "web:reading-mode";
  if (event.signature.startsWith("media.")) return "web:unified-player";
  if (event.signature.startsWith("podcast.")) return "web:podcast-provider";
  return undefined;
}

function getStructuredResource(event: LearningContextEvent) {
  const contentId = event.contentId?.trim();
  if (!contentId) return undefined;

  if (event.sourceType === "podcast") {
    return {
      type: "podcast_episode",
      id: contentId,
      title: event.contentTitle,
    };
  }
  if (event.sourceType === "audiobook") {
    return {
      type: "audiobook_chapter",
      id: contentId,
      title: event.contentTitle,
    };
  }
  return {
    type: "article",
    id: contentId,
    title: event.contentTitle,
  };
}
