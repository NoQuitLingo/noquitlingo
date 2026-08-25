import {
  formatCompanionActivityText,
  formatOngoingActivityText,
  formatRecentActivityItemText,
  type ActivitySnapshotV1,
  type RecentActivityItemV1,
} from "@lumoralingo/shared/current-activity";
import type { CurrentActivityInspectorStateV1 } from "../../shared/ipc";

const BUBBLE_VISIBLE_MS = 4_000;
const MAX_INSPECTOR_JSON_CHARS = 1_200;

const api = window.lumoraContextInspector;
if (!api) throw new Error("Current Activity Inspector preload is unavailable.");

const byId = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`Missing Current Activity Inspector element: ${id}`);
  }
  return element as T;
};

const stage = byId<HTMLElement>("interactive");
const panel = byId<HTMLElement>("panel");
const lumen = byId<HTMLButtonElement>("lumen");
const bubble = byId<HTMLElement>("bubble");
const coverage = byId<HTMLElement>("coverage");
const freshness = byId<HTMLElement>("freshness");
const ongoing = byId<HTMLElement>("ongoing");
const recent = byId<HTMLElement>("recent");
const recentDetails = byId<HTMLElement>("recent-details");
const producers = byId<HTMLElement>("producers");
const sources = byId<HTMLElement>("sources");
const facts = byId<HTMLElement>("facts");
let expanded = false;
let lastActivityKey: string | undefined;
let lastNarrationKey: string | undefined;
let bubbleHideTimer: number | undefined;

function setText(id: string, value: string | number): void {
  byId(id).textContent = String(value);
}

function shortJson(value: unknown): string {
  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) return "—";
    return serialized.length > MAX_INSPECTOR_JSON_CHARS
      ? `${serialized.slice(0, MAX_INSPECTOR_JSON_CHARS - 1)}…`
      : serialized;
  } catch {
    return "[unserializable]";
  }
}

function timeLabel(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "刚刚";
  return date.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function setTimeline(
  container: HTMLElement,
  rows: Array<{ title: string; detail: string; emphasis?: boolean }>,
  emptyLabel: string,
): void {
  container.replaceChildren();
  container.classList.toggle("empty", rows.length === 0);
  if (rows.length === 0) {
    container.textContent = emptyLabel;
    return;
  }
  for (const row of rows) {
    const item = document.createElement("div");
    item.className = `timeline-item${row.emphasis ? " emphasis" : ""}`;
    const title = document.createElement("strong");
    title.textContent = row.title;
    const detail = document.createElement("span");
    detail.textContent = row.detail;
    item.append(title, detail);
    container.append(item);
  }
}

function hideBubble(): void {
  bubble.hidden = true;
  if (bubbleHideTimer !== undefined) {
    window.clearTimeout(bubbleHideTimer);
    bubbleHideTimer = undefined;
  }
}

function showBubble(text: string): void {
  bubble.textContent = text;
  bubble.hidden = false;
  if (bubbleHideTimer !== undefined) {
    window.clearTimeout(bubbleHideTimer);
  }
  bubbleHideTimer = window.setTimeout(() => {
    bubble.hidden = true;
    bubbleHideTimer = undefined;
  }, BUBBLE_VISIBLE_MS);
}

function resourceKey(item: RecentActivityItemV1): string | undefined {
  const type = item.resource?.type?.trim();
  const id = item.resource?.id?.trim();
  return type && id ? `${type}:${id}` : undefined;
}

/** Hide raw replay actions when their aggregate pattern already explains them. */
function recentItemsForDefaultView(
  items: RecentActivityItemV1[],
): RecentActivityItemV1[] {
  const coveredActions = new Set<string>();
  for (const item of items) {
    if (item.kind !== "pattern") continue;
    const key = resourceKey(item);
    if (!key) continue;
    if (item.type === "media.segment_repeated.v1") {
      coveredActions.add(`media.segment_replayed.v1:${key}`);
    }
    if (item.type === "media.range_repeated.v1") {
      coveredActions.add(`media.playback_rewound.v1:${key}`);
    }
  }
  return items.filter((item) => {
    const key = resourceKey(item);
    return !key || !coveredActions.has(`${item.type}:${key}`);
  });
}

function ongoingRows(
  primary: ActivitySnapshotV1 | undefined,
  companions: ActivitySnapshotV1[],
) {
  return [
    ...(primary
      ? [
          {
            title: formatOngoingActivityText(primary),
            detail: "当前",
          },
        ]
      : []),
    ...companions.map((activity) => ({
      title: formatCompanionActivityText(activity),
      detail: "后台",
      emphasis: activity.state?.type === "podcast_playback",
    })),
  ];
}

function render(state: CurrentActivityInspectorStateV1): void {
  const primary = state.context.ongoing.primary;
  const companions = state.context.ongoing.companions;
  const visibleRecent = recentItemsForDefaultView(state.context.recent);

  setTimeline(
    ongoing,
    ongoingRows(primary, companions),
    "暂时没有正在进行的学习活动",
  );
  setTimeline(
    recent,
    visibleRecent.map((item) => ({
      title: formatRecentActivityItemText(item),
      detail: timeLabel(item.updatedAt),
      emphasis: item.kind === "pattern",
    })),
    "最近没有新的学习活动",
  );

  setText("source-count", state.sources.length);
  setText("background-count", companions.length);
  setText("recent-count", state.context.recent.length);
  setText("fact-count", state.recentFacts.length);

  setTimeline(
    recentDetails,
    state.context.recent.map((item) => ({
      title: `${item.kind} · ${item.type}`,
      detail: `${item.updatedAt} · resource ${shortJson(item.resource)} · payload ${shortJson(item.payload || {})}`,
      emphasis: item.kind === "pattern",
    })),
    "暂无 Recent Activity Item",
  );

  coverage.hidden = !state.coverageGap.active;
  coverage.textContent = state.coverageGap.active
    ? state.coverageGap.message || "当前 route 尚无领域 Activity"
    : "";

  const activeProducers = state.producers.filter(
    (producer) => producer.health === "active",
  );
  freshness.dataset.health = activeProducers.length > 0 ? "active" : "offline";
  setText(
    "freshness",
    activeProducers.length > 0
      ? `${activeProducers.length}/${state.producers.length} active`
      : state.producers.length > 0
        ? `${state.producers.length} stale`
        : "offline",
  );

  setTimeline(
    producers,
    state.producers.map((producer) => ({
      title: `${producer.id} · ${producer.health}`,
      detail: `instance=${producer.instanceId} · ${producer.platform}${producer.version ? `/${producer.version}` : ""} · seq=${producer.lastSeq} · lastSeen=${producer.lastSeenAt} · sources=${producer.sourceCount} · gaps=${producer.sequenceGapCount} · drops=${producer.droppedFrameCount} · sanitized=${producer.sanitizerDroppedFieldCount}`,
    })),
    "暂无 Producer",
  );
  setTimeline(
    sources,
    state.sources.map((source) => ({
      title: `${source.contribution.domain} · ${source.ownerId}`,
      detail: `${source.producerId}/${source.producerInstanceId} · ${source.role}/${source.attention} · priority ${source.contribution.priority} · resource ${shortJson(source.contribution.resource)} · state ${shortJson(source.contribution.state)} · ${source.contribution.updatedAt}`,
    })),
    "暂无 Source",
  );
  setTimeline(
    facts,
    state.recentFacts.slice(0, 12).map((fact) => ({
      title: fact.type,
      detail: `${fact.domain} · ${fact.sourceId} · ${fact.occurredAt} · ${fact.projection} · ${shortJson(fact.payload || {})}`,
    })),
    "暂无 Fact",
  );

  const diagnostics = state.diagnostics;
  setText(
    "diagnostics",
    [
      `rejected=${diagnostics.rejectedFrameCount}`,
      `size=${diagnostics.sizeRejectionCount}`,
      `producerLimit=${diagnostics.producerLimitFrameCount}`,
      `duplicate=${diagnostics.duplicateFrameCount}`,
      `retired=${diagnostics.retiredInstanceFrameCount}`,
      `gaps=${diagnostics.sequenceGapCount}`,
      `factDrops=${diagnostics.droppedFactCount}`,
      `invalidFacts=${diagnostics.invalidFactCount}`,
      `sanitized=${diagnostics.sanitizerDroppedFieldCount}`,
      diagnostics.lastRejectionReason
        ? `last=${diagnostics.lastRejectionReason}`
        : "",
    ]
      .filter(Boolean)
      .join(" · "),
  );

  const producerDisconnected =
    state.producers.length === 0 ||
    state.producers.every((producer) => producer.health !== "active");
  stage.dataset.state = producerDisconnected
    ? "disconnected"
    : state.context.recent.some((item) => item.kind === "pattern")
      ? "insight"
      : state.narration
        ? "narrating"
        : "observing";

  const activityKey = primary
    ? `${primary.source.producerId}:${primary.source.sourceId}:${primary.domain}:${primary.activity}:${primary.resource?.id || ""}`
    : undefined;
  const activityChanged = activityKey !== lastActivityKey;
  lastActivityKey = activityKey;

  const friendlyNarration =
    state.narration?.kind === "diagnostic" ? undefined : state.narration;
  if (friendlyNarration) {
    const narrationKey = `${friendlyNarration.kind}:${friendlyNarration.sourceRefs.join("|")}:${friendlyNarration.text}`;
    if (narrationKey !== lastNarrationKey) {
      lastNarrationKey = narrationKey;
      showBubble(friendlyNarration.text);
    }
    return;
  }

  lastNarrationKey = undefined;
  if (activityKey && primary && activityChanged) {
    showBubble(formatOngoingActivityText(primary));
  } else if (!activityKey) {
    hideBubble();
  }
}

function setExpanded(next: boolean): void {
  expanded = next;
  panel.hidden = !expanded;
  lumen.setAttribute("aria-expanded", String(expanded));
}

for (const interactiveElement of [panel, bubble, lumen]) {
  interactiveElement.addEventListener("pointerenter", () => {
    api.setPointerMode("interactive");
  });
  interactiveElement.addEventListener("pointerleave", () => {
    api.setPointerMode("passthrough");
  });
}
lumen.addEventListener("click", () => setExpanded(!expanded));
byId<HTMLButtonElement>("close").addEventListener("click", () => api.close());

const unsubscribe = api.subscribe(render);
void api.getState().then(render);
window.addEventListener(
  "beforeunload",
  () => {
    unsubscribe();
    hideBubble();
  },
  { once: true },
);
