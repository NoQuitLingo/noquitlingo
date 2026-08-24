import type { ContextInspectorStateV1 } from "../../shared/ipc";

const BUBBLE_VISIBLE_MS = 4_000;
const MAX_INSPECTOR_JSON_CHARS = 1_200;

const api = window.lumoraContextInspector;
if (!api) throw new Error("Context Inspector preload is unavailable.");

const byId = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing Context Inspector element: ${id}`);
  return element as T;
};

const stage = byId<HTMLElement>("interactive");
const panel = byId<HTMLElement>("panel");
const lumen = byId<HTMLButtonElement>("lumen");
const bubble = byId<HTMLElement>("bubble");
const coverage = byId<HTMLElement>("coverage");
const freshness = byId<HTMLElement>("freshness");
const producers = byId<HTMLElement>("producers");
const sources = byId<HTMLElement>("sources");
const events = byId<HTMLElement>("events");
const signals = byId<HTMLElement>("signals");
let expanded = false;
let lastContextKey: string | undefined;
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

function setTimeline(
  container: HTMLElement,
  rows: Array<{ title: string; detail: string; signal?: boolean }>,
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
    item.className = `timeline-item${row.signal ? " signal" : ""}`;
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
  if (bubbleHideTimer === undefined) {
    bubbleHideTimer = window.setTimeout(() => {
      bubble.hidden = true;
      bubbleHideTimer = undefined;
    }, BUBBLE_VISIBLE_MS);
  }
}

function render(state: ContextInspectorStateV1): void {
  const active = state.activeSource;
  const activeTitle =
    active?.surface.resource?.title || active?.surface.title || active?.domain;
  setText("active-title", activeTitle || "等待 Context…");
  setText(
    "active-detail",
    active
      ? `${active.surface.kind} · ${active.producerId} · ${active.ownerId} · ${active.domain} · ${active.attention}`
      : "尚无活跃 Source",
  );
  setText(
    "active-focus",
    active
      ? `resource ${shortJson(active.surface.resource)} · focus ${shortJson(active.surface.focus)}`
      : "尚无 resource / focus",
  );
  setText("producer-count", state.producers.length);
  setText("source-count", state.sources.length);
  setText("event-count", state.recentEvents.length);
  setText("signal-count", state.derivedSignals.length);

  coverage.hidden = !state.coverageGap.active;
  coverage.textContent = state.coverageGap.active
    ? state.coverageGap.message || "当前 route 尚无领域 Context"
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
      title: `${source.domain} · ${source.ownerId}`,
      detail: `${source.producerId}/${source.producerInstanceId} · ${source.role}/${source.attention} · priority ${source.surface.priority} · resource ${shortJson(source.surface.resource)} · focus ${shortJson(source.surface.focus)} · ${source.surface.updatedAt}`,
    })),
    "暂无 Source",
  );
  setTimeline(
    events,
    state.recentEvents.slice(0, 12).map((event) => ({
      title: event.type,
      detail: `${event.domain} · ${event.sourceId} · ${event.observedAt} · ${shortJson(event.payload || {})}`,
    })),
    "暂无 Event",
  );
  setTimeline(
    signals,
    state.derivedSignals.map((signal) => ({
      title: `${signal.type} · derived`,
      detail: `${signal.updatedAt} → ${signal.expiresAt} · ${shortJson(signal.payload)}`,
      signal: true,
    })),
    "暂无 Signal",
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
      `eventDrops=${diagnostics.droppedEventCount}`,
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
  const visualState = producerDisconnected
    ? "disconnected"
    : state.derivedSignals.length > 0
      ? "insight"
      : state.narration
        ? "narrating"
        : "observing";
  stage.dataset.state = visualState;
  const contextKey =
    active && activeTitle
      ? `${active.producerId}:${active.ownerId}:${activeTitle}`
      : undefined;
  const contextChanged = contextKey !== lastContextKey;
  lastContextKey = contextKey;

  if (state.narration) {
    const narrationKey = `${state.narration.kind}:${state.narration.sourceRefs.join("|")}:${state.narration.text}`;
    if (narrationKey !== lastNarrationKey) {
      lastNarrationKey = narrationKey;
      showBubble(state.narration.text);
    }
    return;
  }

  lastNarrationKey = undefined;
  if (contextKey && activeTitle && contextChanged) {
    showBubble(`当前 Context：${activeTitle}`);
  } else if (!contextKey) {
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
