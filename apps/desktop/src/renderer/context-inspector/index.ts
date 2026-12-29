import {
  createI18nRuntime,
  type I18nRuntime,
  type SupportedUiLocale,
} from "@noquitlingo/i18n";
import {
  formatCompanionActivityMessage,
  formatOngoingActivityMessage,
  formatRecentActivityItemMessage,
  type ActivitySnapshotV1,
  type RecentActivityItemV1,
} from "@noquitlingo/shared/current-activity";
import type {
  ContextInspectorCursorPoint,
  CurrentActivityInspectorStateV1,
} from "../../shared/ipc";

const BUBBLE_VISIBLE_MS = 4_000;
const MAX_INSPECTOR_JSON_CHARS = 1_200;
const WINDOW_DRAG_THRESHOLD_PX = 5;
const WINDOW_DRAG_MARGIN_PX = 16;

const api = (() => {
  const bridge = window.noQuitLingoContextInspector;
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
let i18nRuntimeTask: Promise<I18nRuntime> | undefined;
let renderToken = 0;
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

function getI18nRuntime(locale: SupportedUiLocale): Promise<I18nRuntime> {
  i18nRuntimeTask = i18nRuntimeTask
    ? i18nRuntimeTask.then(async (runtime) => {
        if (runtime.locale !== locale) await runtime.changeLocale(locale);
        return runtime;
      })
    : createI18nRuntime({ locale });
  return i18nRuntimeTask;
}

function applyStaticCopy(runtime: I18nRuntime): void {
  document.documentElement.lang = runtime.locale;
  document.documentElement.dir = runtime.direction;
  document.title = runtime.t("desktop:inspector.documentTitle");
  panel.setAttribute("aria-label", runtime.t("desktop:inspector.panelLabel"));
  byId("close").setAttribute(
    "aria-label",
    runtime.t("desktop:inspector.close"),
  );
  byId("summary-grid").setAttribute(
    "aria-label",
    runtime.t("desktop:inspector.summaryLabel"),
  );
  lumen.setAttribute("aria-label", runtime.t("desktop:inspector.toggle"));
  lumen
    .querySelector("svg")
    ?.setAttribute("aria-label", runtime.t("desktop:inspector.lumenLabel"));

  const labels = {
    "inspector-eyebrow": "desktop:inspector.eyebrow",
    "inspector-title": "desktop:inspector.title",
    "ongoing-label": "desktop:inspector.ongoing",
    "recent-label": "desktop:inspector.recent",
    "advanced-label": "desktop:inspector.advanced",
    "sources-count-label": "desktop:inspector.sources",
    "background-count-label": "desktop:inspector.background",
    "recent-count-label": "desktop:inspector.recentCount",
    "facts-count-label": "desktop:inspector.facts",
    "producers-label": "desktop:inspector.producers",
    "registered-sources-label": "desktop:inspector.registeredSources",
    "recent-items-label": "desktop:inspector.recentItems",
    "confirmed-facts-label": "desktop:inspector.confirmedFacts",
    "runtime-diagnostics-label": "desktop:inspector.runtimeDiagnostics",
  } as const;
  for (const [id, messageId] of Object.entries(labels)) {
    setText(id, runtime.t(messageId));
  }
  document.documentElement.dataset.i18nReady = "true";
}

function timeLabel(value: string, runtime: I18nRuntime): string {
  const formatted = runtime.formatter.formatInstant(value, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  return formatted || runtime.t("activity:inspector.justNow");
}

function setTimeline(
  container: HTMLElement,
  rows: Array<{ heading: string; detail: string; emphasis?: boolean }>,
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
    const heading = document.createElement("strong");
    heading.textContent = row.heading;
    const detail = document.createElement("span");
    detail.textContent = row.detail;
    item.append(heading, detail);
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
  syncSurfaceRegions();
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
  runtime: I18nRuntime,
) {
  return [
    ...(primary
      ? [
          {
            heading: runtime.formatMessage(
              formatOngoingActivityMessage(primary),
            ),
            detail: runtime.t("activity:inspector.current"),
          },
        ]
      : []),
    ...companions.map((activity) => ({
      heading: runtime.formatMessage(formatCompanionActivityMessage(activity)),
      detail: runtime.t("activity:inspector.background"),
      emphasis: activity.state?.type === "podcast_playback",
    })),
  ];
}

async function render(state: CurrentActivityInspectorStateV1): Promise<void> {
  const token = ++renderToken;
  const runtime = await getI18nRuntime(state.uiLocale);
  if (token !== renderToken) return;
  applyStaticCopy(runtime);
  const primary = state.context.ongoing.primary;
  const companions = state.context.ongoing.companions;
  const visibleRecent = recentItemsForDefaultView(state.context.recent);

  setTimeline(
    ongoing,
    ongoingRows(primary, companions, runtime),
    runtime.t("activity:inspector.noOngoing"),
  );
  setTimeline(
    recent,
    visibleRecent.map((item) => ({
      heading: runtime.formatMessage(formatRecentActivityItemMessage(item)),
      detail: timeLabel(item.updatedAt, runtime),
      emphasis: item.kind === "pattern",
    })),
    runtime.t("activity:inspector.noRecent"),
  );

  setText("source-count", state.sources.length);
  setText("background-count", companions.length);
  setText("recent-count", state.context.recent.length);
  setText("fact-count", state.recentFacts.length);

  setTimeline(
    recentDetails,
    state.context.recent.map((item) => ({
      heading: `${item.kind} · ${item.type}`,
      detail: `${item.updatedAt} · ${runtime.t("desktop:inspector.resource")} ${shortJson(item.resource)} · ${runtime.t("desktop:inspector.payload")} ${shortJson(item.payload || {})}`,
      emphasis: item.kind === "pattern",
    })),
    runtime.t("desktop:inspector.noRecentItems"),
  );

  coverage.hidden = !state.coverageGap.active;
  coverage.textContent = state.coverageGap.active
    ? runtime.t("activity:diagnostics.coverageGap")
    : "";

  const activeProducers = state.producers.filter(
    (producer) => producer.health === "active",
  );
  freshness.dataset.health = activeProducers.length > 0 ? "active" : "offline";
  setText(
    "freshness",
    activeProducers.length > 0
      ? runtime.t("desktop:inspector.active", {
          active: activeProducers.length,
          total: state.producers.length,
        })
      : state.producers.length > 0
        ? runtime.t("desktop:inspector.stale", {
            count: state.producers.length,
          })
        : runtime.t("desktop:inspector.offline"),
  );

  setTimeline(
    producers,
    state.producers.map((producer) => ({
      heading: `${producer.id} · ${producer.health}`,
      detail: `instance=${producer.instanceId} · ${producer.platform}${producer.version ? `/${producer.version}` : ""} · seq=${producer.lastSeq} · lastSeen=${producer.lastSeenAt} · sources=${producer.sourceCount} · gaps=${producer.sequenceGapCount} · drops=${producer.droppedFrameCount} · sanitized=${producer.sanitizerDroppedFieldCount}`,
    })),
    runtime.t("desktop:inspector.noProducers"),
  );
  setTimeline(
    sources,
    state.sources.map((source) => ({
      heading: `${source.contribution.domain} · ${source.ownerId}`,
      detail: `${source.producerId}/${source.producerInstanceId} · ${source.role}/${source.attention} · priority ${source.contribution.priority} · resource ${shortJson(source.contribution.resource)} · state ${shortJson(source.contribution.state)} · ${source.contribution.updatedAt}`,
    })),
    runtime.t("desktop:inspector.noSources"),
  );
  setTimeline(
    facts,
    state.recentFacts.slice(0, 12).map((fact) => ({
      heading: fact.type,
      detail: `${fact.domain} · ${fact.sourceId} · ${fact.occurredAt} · ${fact.projection} · ${shortJson(fact.payload || {})}`,
    })),
    runtime.t("desktop:inspector.noFacts"),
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
    const narrationKey = `${friendlyNarration.kind}:${friendlyNarration.sourceRefs.join("|")}:${JSON.stringify(friendlyNarration.message)}`;
    if (narrationKey !== lastNarrationKey) {
      lastNarrationKey = narrationKey;
      showBubble(runtime.formatMessage(friendlyNarration.message));
    }
    return;
  }

  lastNarrationKey = undefined;
  if (activityKey && primary && activityChanged) {
    showBubble(runtime.formatMessage(formatOngoingActivityMessage(primary)));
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
let lastSurfaceRegions = "";

function syncSurfaceRegions(): void {
  const regions = interactiveElements
    .filter((element) => !element.hidden && element.getClientRects().length > 0)
    .map((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    });
  const layout = stage.dataset.layout ?? "compact";
  const signature = JSON.stringify([layout, regions]);
  if (signature === lastSurfaceRegions) return;
  lastSurfaceRegions = signature;
  api.setSurfaceRegions(regions, layout);
}

const surfaceObserver = new ResizeObserver(syncSurfaceRegions);
for (const element of interactiveElements) surfaceObserver.observe(element);

const hoveredInteractiveElements = new Set<HTMLElement>();
const windowDragSurfaces = Array.from(
  document.querySelectorAll<HTMLElement>("[data-window-drag]"),
);

function syncPointerMode(): void {
  api.setPointerMode(
    activeWindowDrag
      ? "dragging"
      : hoveredInteractiveElements.size > 0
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
  syncSurfaceRegions();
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
  syncSurfaceRegions();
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
  if (location.hash === "#windowed") {
    surface.removeAttribute("data-window-drag");
    surface.style.cursor = surface === lumen ? "pointer" : "default";
    continue;
  }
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
window.addEventListener("blur", () => finishWindowDrag());
window.addEventListener("pointercancel", () => finishWindowDrag());
window.addEventListener("resize", () => {
  clampStageToViewport();
  syncSurfaceRegions();
});

lumen.addEventListener("click", () => setExpanded(!expanded));
byId<HTMLButtonElement>("close").addEventListener("click", () => api.close());

function markRendererReady(): void {
  document.documentElement.dataset.inspectorReady = "true";
  api.ready();
}

const unsubscribe = api.subscribe((state) => {
  void render(state);
});
void api
  .getState()
  .then(async (state) => {
    await render(state);
    syncWindowLayoutMode();
    markRendererReady();
  })
  .catch(markRendererReady);
window.addEventListener(
  "beforeunload",
  () => {
    unsubscribe();
    surfaceObserver.disconnect();
    hideBubble();
  },
  { once: true },
);
