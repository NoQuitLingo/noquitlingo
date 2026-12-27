import { Platform } from "react-native";

// Temporary, local-only diagnostics for user-operated Android tab reproduction.
// No console/network sink, content, route parameters, or account information.
// RAF gaps measure JS callback scheduling, NOT native frame/presentation time.
type Stage =
  | "navigation-returned"
  | "route-focused"
  | "button-layout"
  | "button-ref"
  | "host-ref"
  | "selection-effect"
  | "selection-hit"
  | "selection-miss"
  | "selection-publish"
  | "selection-unchanged"
  | "measure-request"
  | "measure-start"
  | "measure-host"
  | "measure-button"
  | "measure-stale";

type Trace = {
  id: number;
  tab: string;
  startedAtUnixMs: number;
  elapsedMs: number;
  endedBy?: "window-ended" | "next-press" | "stopped";
  counts: Partial<Record<Stage, number>>;
  events: { ms: number; stage: Stage; value?: number }[];
  omittedEvents: number;
  jsRafCallbacks: number;
  jsRafMaxGapMs: number;
  jsRafGapsOver50Ms: { ms: number; gapMs: number }[];
};
type TraceStore = {
  enabled: boolean;
  windowMs: number;
  traces: Trace[];
  stop: () => void;
};

const WINDOW_MS = 3000;
const MAX_TRACES = 20;
const MAX_EVENTS = 48;
const tabs: Record<string, string> = {
  "mobile-tab-home": "home",
  "mobile-tab-library": "library",
  "mobile-tab-podcast": "podcast",
  "mobile-tab-review": "review",
  "mobile-tab-stats": "stats",
  "mobile-tab-settings": "settings",
};
const routes: Record<string, string> = {
  nav: "home",
  library: "library",
  podcast: "podcast",
  index: "review",
  stats: "stats",
  settings: "settings",
};
const round = (n: number) => Math.round(n * 10) / 10;
let active: Trace | undefined;
let startedAt = 0;
let sequence = 0;
let frame: number | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
const store: TraceStore | undefined =
  __DEV__ && Platform.OS === "android"
    ? { enabled: true, windowMs: WINDOW_MS, traces: [], stop: stopTrace }
    : undefined;

if (store) {
  const scope = globalThis as typeof globalThis & {
    __NOQUITLINGO_TAB_TRACE__?: TraceStore;
  };
  scope.__NOQUITLINGO_TAB_TRACE__?.stop();
  scope.__NOQUITLINGO_TAB_TRACE__ = store;
}

function finish(endedBy: Trace["endedBy"]) {
  if (!active || !store) return;
  if (frame !== undefined) cancelAnimationFrame(frame);
  if (timer !== undefined) clearTimeout(timer);
  frame = undefined;
  timer = undefined;
  active.elapsedMs = round(performance.now() - startedAt);
  active.endedBy = endedBy;
  active.jsRafMaxGapMs = round(active.jsRafMaxGapMs);
  store.traces.push(active);
  if (store.traces.length > MAX_TRACES) store.traces.shift();
  active = undefined;
}

function stopTrace() {
  finish("stopped");
  if (store) store.enabled = false;
}

export function startTabNavigationTrace(testID: string | undefined) {
  if (!store?.enabled) return;
  finish("next-press");
  startedAt = performance.now();
  const current: Trace = {
    id: ++sequence,
    tab: (testID && Object.hasOwn(tabs, testID) && tabs[testID]) || "unknown",
    startedAtUnixMs: Date.now(),
    elapsedMs: 0,
    counts: {},
    events: [],
    omittedEvents: 0,
    jsRafCallbacks: 0,
    jsRafMaxGapMs: 0,
    jsRafGapsOver50Ms: [],
  };
  active = current;
  let previous = startedAt;
  const sample = () => {
    if (active !== current) return;
    if (!store?.enabled) {
      finish("stopped");
      return;
    }
    const now = performance.now();
    const gap = now - previous;
    previous = now;
    current.jsRafCallbacks += 1;
    current.jsRafMaxGapMs = Math.max(current.jsRafMaxGapMs, gap);
    if (gap > 50 && current.jsRafGapsOver50Ms.length < 8) {
      current.jsRafGapsOver50Ms.push({
        ms: round(now - startedAt),
        gapMs: round(gap),
      });
    }
    frame = requestAnimationFrame(sample);
  };
  frame = requestAnimationFrame(sample);
  timer = setTimeout(() => finish("window-ended"), WINDOW_MS);
}

export function markTabNavigationTrace(stage: Stage, value?: number) {
  if (!active || !store?.enabled) return;
  active.counts[stage] = (active.counts[stage] ?? 0) + 1;
  if (active.events.length < MAX_EVENTS) {
    active.events.push({
      ms: round(performance.now() - startedAt),
      stage,
      ...(value !== undefined && Number.isFinite(value)
        ? { value: round(value) }
        : {}),
    });
  } else {
    active.omittedEvents += 1;
  }
}

export function markTabNavigationFocus(routeName: string) {
  if (Object.hasOwn(routes, routeName) && routes[routeName] === active?.tab) {
    markTabNavigationTrace("route-focused");
  }
}
