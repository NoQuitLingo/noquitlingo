import type {
  ContextHubSnapshotV1,
  HubContextEventV1,
  HubLearningContextSourceV1,
  MediaLearningContextFocus,
  NarrationItemV1,
} from "./types";

export interface NarrationProjectorOptions {
  minimumIntervalMs?: number;
  narrationLifetimeMs?: number;
  rememberedKeyLimit?: number;
}

export interface NarrationProjector {
  project: (
    snapshot: ContextHubSnapshotV1,
    nowMs?: number,
  ) => NarrationItemV1 | undefined;
  reset: () => void;
}

interface NarrationCandidate {
  key: string;
  kind: NarrationItemV1["kind"];
  text: string;
  priority: number;
  sourceRefs: string[];
}

function plainText(value: unknown, fallback = ""): string {
  if (typeof value !== "string") return fallback;
  const normalized = value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/</g, "‹")
    .replace(/>/g, "›")
    .replace(/&/g, "＆")
    .replace(/\s+/g, " ")
    .trim();
  return normalized.length > 80 ? `${normalized.slice(0, 79)}…` : normalized;
}

function finiteInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : null;
}

function eventCandidate(event: HubContextEventV1): NarrationCandidate {
  const term = plainText(event.payload?.term, "某个词/短语");
  const segmentNumber =
    finiteInteger(event.payload?.segmentNumber) ??
    (finiteInteger(event.payload?.sentenceIndex) ?? -1) + 1;
  let text: string = event.type;
  if (event.type === "reading.lookup.v1" || event.type === "media.lookup.v1") {
    text = `查询了 “${term}”`;
  } else if (event.type === "media.bookmark_sentence.v1") {
    text = segmentNumber > 0 ? `收藏了第 ${segmentNumber} 句` : "收藏了当前句";
  } else if (event.type === "media.unclear_mark.v1") {
    text =
      segmentNumber > 0 ? `标记了第 ${segmentNumber} 句` : "标记了当前片段";
  } else if (event.type === "media.segment_replayed.v1") {
    text =
      segmentNumber > 0 ? `回放了第 ${segmentNumber} 句` : "回放了当前片段";
  } else if (event.type === "media.playback_rewound.v1") {
    const fromSec = finiteInteger(event.payload?.fromSec);
    const toSec = finiteInteger(event.payload?.toSec);
    text =
      fromSec !== null && toSec !== null
        ? `从 ${fromSec} 秒回听到 ${toSec} 秒`
        : "向后回听了当前内容";
  } else if (event.type === "library.item_opened.v1") {
    const resourceTitle = plainText(event.resource?.title);
    text = resourceTitle ? `打开了《${resourceTitle}》` : "打开了学习内容";
  }
  return {
    key: `event:${event.producerId}:${event.id}`,
    kind: "event",
    text,
    priority: 60,
    sourceRefs: [event.producerId, event.sourceId, event.id],
  };
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function semanticGenericFocusSignature(
  data: Record<string, unknown> | undefined,
): string {
  if (!data) return "";
  const skipKey =
    /(?:^loading$|count$|position|duration|progress|playbackRate|isPlaying|storage)/i;
  const visit = (value: unknown, depth: number): unknown => {
    if (depth > 2 || value == null) return value;
    if (typeof value === "string") return plainText(value);
    if (typeof value === "number" || typeof value === "boolean") return value;
    if (Array.isArray(value)) {
      return value.slice(0, 4).map((entry) => visit(entry, depth + 1));
    }
    if (typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .filter(([key]) => !skipKey.test(key))
          .slice(0, 12)
          .map(([key, entry]) => [key, visit(entry, depth + 1)]),
      );
    }
    return undefined;
  };
  return JSON.stringify(visit(data, 0)).slice(0, 500);
}

function genericCurrentContextText(
  activeSource: HubLearningContextSourceV1,
  title: string,
): string | undefined {
  const focus = activeSource.surface.focus;
  if (!focus || !("data" in focus)) return undefined;
  const data = recordValue(focus.data);
  if (!data) return undefined;

  const selectedContinue = recordValue(data.selectedContinueItem);
  const selectedItem = recordValue(data.selectedItem);
  const selectedTitle = plainText(
    selectedContinue?.episodeTitle ||
      selectedContinue?.title ||
      selectedItem?.title,
  );
  if (selectedTitle) {
    return activeSource.domain === "podcast"
      ? `继续收听《${selectedTitle}》`
      : `选择了《${selectedTitle}》`;
  }

  if (activeSource.domain === "library") {
    const sourceTitle = plainText(data.sourceTitle);
    const collectionTitle = plainText(data.collectionTitle);
    if (sourceTitle && collectionTitle) {
      return `正在浏览 ${sourceTitle} · ${collectionTitle}`;
    }
    if (sourceTitle) return `正在浏览 ${sourceTitle}`;
  }

  const phase = plainText(data.phase);
  if (phase) return title ? `${title} · ${phase}` : phase;
  return undefined;
}

function currentContextCandidate(
  activeSource: HubLearningContextSourceV1,
): NarrationCandidate {
  const title = plainText(
    activeSource.surface.resource?.title || activeSource.surface.title,
  );
  const focus = activeSource.surface.focus;
  const mediaFocus =
    focus?.type === "media" && "playback" in focus
      ? (focus as MediaLearningContextFocus)
      : undefined;
  let text = title
    ? `当前 Context：《${title}》`
    : `当前 Context：${activeSource.domain}`;
  if (activeSource.surface.kind === "reading") {
    text = title ? `正在阅读《${title}》` : "正在阅读";
  } else if (activeSource.surface.kind === "media") {
    if (mediaFocus?.activeSegment) {
      text = `正在精听第 ${mediaFocus.activeSegment.index + 1} 句`;
    } else if (mediaFocus?.playback.isPlaying) {
      text = title ? `开始播放《${title}》` : "开始播放";
    } else {
      text = title ? `当前媒体《${title}》` : "当前媒体 Context";
    }
  } else if (activeSource.surface.kind === "review") {
    text = "正在复习";
  }
  text = genericCurrentContextText(activeSource, title) ?? text;
  const genericFocus =
    focus && "data" in focus
      ? semanticGenericFocusSignature(recordValue(focus.data))
      : "";
  const focusSignature = mediaFocus
    ? `${mediaFocus.playback.isPlaying}:${mediaFocus.activeSegment?.index ?? ""}`
    : genericFocus;
  return {
    key: `current:${activeSource.producerId}:${activeSource.ownerId}:${activeSource.surface.resource?.id ?? ""}:${focusSignature}`,
    kind: "current_context",
    text,
    priority: 40,
    sourceRefs: [activeSource.producerId, activeSource.ownerId],
  };
}

export function createNarrationProjector(
  options: NarrationProjectorOptions = {},
): NarrationProjector {
  const minimumIntervalMs = options.minimumIntervalMs ?? 800;
  const narrationLifetimeMs = options.narrationLifetimeMs ?? 6_000;
  const rememberedKeyLimit = Math.max(1, options.rememberedKeyLimit ?? 240);
  const seenKeys = new Set<string>();
  const seenKeyOrder: string[] = [];
  let lastNarratedAtMs = Number.NEGATIVE_INFINITY;
  let counter = 0;

  return {
    project(snapshot, nowMs = Date.now()) {
      const candidates: NarrationCandidate[] = [];

      if (snapshot.coverageGap.active) {
        candidates.push({
          key: `diagnostic:coverage:${snapshot.coverageGap.detectedAt ?? snapshot.coverageGap.routePathname ?? "unknown"}`,
          kind: "diagnostic",
          text:
            snapshot.coverageGap.message ||
            "当前页面仅捕获到路由，尚无领域 Context",
          priority: 100,
          sourceRefs: snapshot.coverageGap.routePathname
            ? [snapshot.coverageGap.routePathname]
            : [],
        });
      }
      const staleProducer = snapshot.producers.find(
        (producer) => producer.health !== "active",
      );
      if (staleProducer) {
        candidates.push({
          key: `diagnostic:producer:${staleProducer.id}:${staleProducer.instanceId}:${staleProducer.health}`,
          kind: "diagnostic",
          text:
            staleProducer.health === "stale"
              ? `Context Producer ${plainText(staleProducer.id)} 已过期`
              : `Context Producer ${plainText(staleProducer.id)} 已断开`,
          priority: 100,
          sourceRefs: [staleProducer.id, staleProducer.instanceId],
        });
      }
      if (snapshot.diagnostics.sequenceGapCount > 0) {
        candidates.push({
          key: `diagnostic:sequence-gap:${snapshot.diagnostics.sequenceGapCount}`,
          kind: "diagnostic",
          text: `Context 序列缺失 ${snapshot.diagnostics.sequenceGapCount} 帧`,
          priority: 100,
          sourceRefs: [],
        });
      }

      for (const signal of snapshot.derivedSignals) {
        const segmentNumber = finiteInteger(signal.payload.segmentNumber) ?? 0;
        const count =
          finiteInteger(signal.payload.count) ?? signal.sourceEventIds.length;
        const windowSeconds = finiteInteger(signal.payload.windowSeconds) ?? 40;
        candidates.push({
          key: `signal:${signal.id}`,
          kind: "derived_signal",
          text:
            signal.type === "media.segment_repeated.v1" && segmentNumber > 0
              ? `${windowSeconds} 秒内回放第 ${segmentNumber} 句 ${count} 次`
              : signal.type === "media.range_repeated.v1"
                ? `${windowSeconds} 秒内反复回听 ${finiteInteger(signal.payload.startSec) ?? 0} 秒附近 ${count} 次`
                : "检测到重复行为模式",
          priority: 80,
          sourceRefs: [signal.id, ...signal.sourceEventIds],
        });
      }
      for (const event of snapshot.recentEvents) {
        candidates.push(eventCandidate(event));
      }
      if (snapshot.activeSource) {
        candidates.push(currentContextCandidate(snapshot.activeSource));
      }

      const candidate = candidates
        .filter((entry) => !seenKeys.has(entry.key))
        .sort((left, right) => right.priority - left.priority)[0];
      if (!candidate) return undefined;
      if (
        candidate.priority < 100 &&
        nowMs - lastNarratedAtMs < minimumIntervalMs
      ) {
        return undefined;
      }

      seenKeys.add(candidate.key);
      seenKeyOrder.push(candidate.key);
      while (seenKeyOrder.length > rememberedKeyLimit) {
        const oldestKey = seenKeyOrder.shift();
        if (oldestKey) seenKeys.delete(oldestKey);
      }
      lastNarratedAtMs = nowMs;
      counter += 1;
      return {
        id: `narration-${nowMs}-${counter}`,
        kind: candidate.kind,
        text: plainText(candidate.text, "Context 已更新"),
        priority: candidate.priority,
        createdAt: new Date(nowMs).toISOString(),
        expiresAt: new Date(nowMs + narrationLifetimeMs).toISOString(),
        sourceRefs: candidate.sourceRefs,
      };
    },
    reset() {
      seenKeys.clear();
      seenKeyOrder.splice(0);
      lastNarratedAtMs = Number.NEGATIVE_INFINITY;
      counter = 0;
    },
  };
}
