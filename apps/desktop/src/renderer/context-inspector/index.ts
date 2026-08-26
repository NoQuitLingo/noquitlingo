import {
  formatCompanionActivityText,
  formatOngoingActivityText,
  formatRecentActivityItemText,
  type ActivitySnapshotV1,
  type RecentActivityItemV1,
} from "@lumoralingo/shared/current-activity";
import type {
  ContextInspectorCursorPoint,
  CurrentActivityInspectorStateV1,
} from "../../shared/ipc";

const BUBBLE_VISIBLE_MS = 4_000;
const MAX_INSPECTOR_JSON_CHARS = 1_200;
const WINDOW_DRAG_THRESHOLD_PX = 5;
const WINDOW_DRAG_MARGIN_PX = 16;

const api = (() => {
  const bridge = window.lumoraContextInspector;
  if (!bridge) {
    throw new Error("Current Activity Inspector preload is unavailable.");
  }
  return bridge;
})();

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
type WindowDragState = {
  surface: HTMLElement;
  moved: boolean;
  startCursor?: ContextInspectorCursorPoint;
  originRight: number;
  originBottom: number;
  width: number;
  height: number;
};
let activeWindowDrag: WindowDragState | undefined;
let suppressedClickSurface: HTMLElement | undefined;
let suppressedClickToken = 0;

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

function clampStageToViewport(): void {
  const bounds = stage.getBoundingClientRect();
  const style = getComputedStyle(stage);
  const currentRight = Number.parseFloat(style.right) || WINDOW_DRAG_MARGIN_PX;
  const currentBottom =
    Number.parseFloat(style.bottom) || WINDOW_DRAG_MARGIN_PX;
  stage.style.right = `${clamp(
    currentRight,
    WINDOW_DRAG_MARGIN_PX,
    Math.max(
      WINDOW_DRAG_MARGIN_PX,
      window.innerWidth - WINDOW_DRAG_MARGIN_PX - bounds.width,
    ),
  )}px`;
  stage.style.bottom = `${clamp(
    currentBottom,
    WINDOW_DRAG_MARGIN_PX,
    Math.max(
      WINDOW_DRAG_MARGIN_PX,
      window.innerHeight - WINDOW_DRAG_MARGIN_PX - bounds.height,
    ),
  )}px`;
}

function syncWindowLayoutMode(): void {
  stage.dataset.layout = expanded
    ? "expanded"
    : bubble.hidden
      ? "compact"
      : "narration";
  clampStageToViewport();
}

function hideBubble(): void {
  bubble.hidden = true;
  syncWindowLayoutMode();
  if (bubbleHideTimer !== undefined) {
    window.clearTimeout(bubbleHideTimer);
    bubbleHideTimer = undefined;
  }
}

function showBubble(text: string): void {
  bubble.textContent = text;
  bubble.hidden = false;
  syncWindowLayoutMode();
  if (bubbleHideTimer !== undefined) {
    window.clearTimeout(bubbleHideTimer);
  }
  bubbleHideTimer = window.setTimeout(() => {
    bubble.hidden = true;
    bubbleHideTimer = undefined;
    syncWindowLayoutMode();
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
  syncWindowLayoutMode();
}

const interactiveElements = [panel, bubble, lumen];
const hoveredInteractiveElements = new Set<HTMLElement>();
const windowDragSurfaces = Array.from(
  document.querySelectorAll<HTMLElement>("[data-window-drag]"),
);

function syncPointerMode(): void {
  api.setPointerMode(
    activeWindowDrag || hoveredInteractiveElements.size > 0
      ? "interactive"
      : "passthrough",
  );
}

function refreshHoveredInteractiveElements(): void {
  hoveredInteractiveElements.clear();
  for (const element of interactiveElements) {
    if (element.matches(":hover")) hoveredInteractiveElements.add(element);
  }
}

function suppressNextClick(surface: HTMLElement): void {
  suppressedClickSurface = surface;
  const token = ++suppressedClickToken;
  window.setTimeout(() => {
    if (suppressedClickToken === token) suppressedClickSurface = undefined;
  }, 0);
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), maximum);
}

function updateWindowDrag(
  drag: WindowDragState,
  cursor: ContextInspectorCursorPoint,
): void {
  const startCursor = drag.startCursor;
  if (!startCursor) {
    drag.startCursor = cursor;
    return;
  }
  const deltaX = cursor.x - startCursor.x;
  const deltaY = cursor.y - startCursor.y;
  if (!drag.moved) {
    if (Math.hypot(deltaX, deltaY) < WINDOW_DRAG_THRESHOLD_PX) return;
    drag.moved = true;
    drag.surface.classList.add("is-window-dragging");
    stage.classList.add("is-window-dragging");
  }
  const maximumRight = Math.max(
    WINDOW_DRAG_MARGIN_PX,
    window.innerWidth - WINDOW_DRAG_MARGIN_PX - drag.width,
  );
  const maximumBottom = Math.max(
    WINDOW_DRAG_MARGIN_PX,
    window.innerHeight - WINDOW_DRAG_MARGIN_PX - drag.height,
  );
  stage.style.right = `${clamp(
    drag.originRight - deltaX,
    WINDOW_DRAG_MARGIN_PX,
    maximumRight,
  )}px`;
  stage.style.bottom = `${clamp(
    drag.originBottom - deltaY,
    WINDOW_DRAG_MARGIN_PX,
    maximumBottom,
  )}px`;
}

async function pollWindowDrag(drag: WindowDragState): Promise<void> {
  while (activeWindowDrag === drag) {
    let cursor: ContextInspectorCursorPoint;
    try {
      cursor = await api.getCursorScreenPoint();
    } catch {
      return;
    }
    if (activeWindowDrag !== drag) return;
    updateWindowDrag(drag, cursor);
    await new Promise<void>((resolveFrame) => {
      window.requestAnimationFrame(() => resolveFrame());
    });
  }
}

function finishWindowDrag(event?: MouseEvent): void {
  const drag = activeWindowDrag;
  if (!drag) return;
  if (drag.moved) {
    if (event) event.preventDefault();
    suppressNextClick(drag.surface);
  }
  drag.surface.classList.remove("is-window-dragging");
  stage.classList.remove("is-window-dragging");
  activeWindowDrag = undefined;
  refreshHoveredInteractiveElements();
  syncPointerMode();
}

for (const interactiveElement of interactiveElements) {
  interactiveElement.addEventListener("pointerenter", () => {
    hoveredInteractiveElements.add(interactiveElement);
    syncPointerMode();
  });
  interactiveElement.addEventListener("pointerleave", () => {
    hoveredInteractiveElements.delete(interactiveElement);
    syncPointerMode();
  });
}

for (const surface of windowDragSurfaces) {
  surface.addEventListener("pointerdown", (event) => {
    if (activeWindowDrag || !event.isPrimary || event.button !== 0) {
      return;
    }
    const target = event.target;
    if (!(target instanceof Element)) return;
    const nestedControl = target.closest<HTMLElement>(
      "[data-window-drag-ignore], button, a, input, textarea, select, summary",
    );
    if (nestedControl && nestedControl !== surface) return;
    const stageBounds = stage.getBoundingClientRect();
    const drag: WindowDragState = {
      surface,
      moved: false,
      originRight: window.innerWidth - stageBounds.right,
      originBottom: window.innerHeight - stageBounds.bottom,
      width: stageBounds.width,
      height: stageBounds.height,
    };
    activeWindowDrag = drag;
    syncPointerMode();
    void pollWindowDrag(drag);
  });
  surface.addEventListener(
    "click",
    (event) => {
      if (suppressedClickSurface !== surface) return;
      suppressedClickSurface = undefined;
      suppressedClickToken += 1;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    { capture: true },
  );
}

window.addEventListener("mouseup", (event) => finishWindowDrag(event));
window.addEventListener("resize", clampStageToViewport);

lumen.addEventListener("click", () => setExpanded(!expanded));
byId<HTMLButtonElement>("close").addEventListener("click", () => api.close());

function markRendererReady(): void {
  document.documentElement.dataset.inspectorReady = "true";
  api.ready();
}

const unsubscribe = api.subscribe(render);
void api
  .getState()
  .then((state) => {
    render(state);
    syncWindowLayoutMode();
    markRendererReady();
  })
  .catch(markRendererReady);
window.addEventListener(
  "beforeunload",
  () => {
    unsubscribe();
    hideBubble();
  },
  { once: true },
);
