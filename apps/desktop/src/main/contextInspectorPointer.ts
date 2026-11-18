import type { BrowserWindow, Point, Rectangle } from "electron";
import type { ContextInspectorPointerMode } from "../shared/ipc";

const MAX_SURFACES = 3; // panel, narration bubble, Lumen
const POINTER_POLL_MS = 16;

type PointerWindow = Pick<
  BrowserWindow,
  "getContentBounds" | "setIgnoreMouseEvents"
>;

function parseRegions(value: unknown, bounds: Rectangle): Rectangle[] | null {
  if (!Array.isArray(value) || value.length > MAX_SURFACES) return null;
  const regions: Rectangle[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") return null;
    const { x, y, width, height } = raw as Rectangle;
    if (![x, y, width, height].every(Number.isFinite)) return null;
    if (
      width <= 0 ||
      height <= 0 ||
      width > bounds.width ||
      height > bounds.height
    ) {
      return null;
    }
    const left = Math.max(0, x);
    const top = Math.max(0, y);
    const right = Math.min(bounds.width, x + width);
    const bottom = Math.min(bounds.height, y + height);
    if (right > left && bottom > top) {
      regions.push({
        x: left,
        y: top,
        width: right - left,
        height: bottom - top,
      });
    }
  }
  return regions;
}

/** Keep native input ownership independent from transparent-window rendering. */
export function createContextInspectorPointer(
  win: PointerWindow,
  platform: NodeJS.Platform,
  getCursorScreenPoint: () => Point,
) {
  let regions: Rectangle[] = [];
  let mode: ContextInspectorPointerMode = "passthrough";
  let visible = false;
  let lastIgnore: boolean | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;

  const apply = () => {
    let ignore = mode === "passthrough";
    if (platform === "win32") {
      let overSurface = false;
      if (visible && regions.length > 0 && mode !== "dragging") {
        const cursor = getCursorScreenPoint();
        const bounds = win.getContentBounds();
        const x = cursor.x - bounds.x;
        const y = cursor.y - bounds.y;
        overSurface = regions.some(
          (r) =>
            x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height,
        );
      }
      ignore = !visible || (mode !== "dragging" && !overSurface);
    }
    if (ignore === lastIgnore) return;
    lastIgnore = ignore;
    // Windows forwarded mouse movement lets the invisible renderer overwrite
    // the underlying app's cursor. Read the OS cursor instead. Never clip/shape
    // this transparent window: input policy must not change sprite painting.
    if (ignore && platform !== "win32") {
      win.setIgnoreMouseEvents(true, { forward: true });
    } else {
      win.setIgnoreMouseEvents(ignore);
    }
  };

  const stop = () => {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
  };
  const reset = () => {
    regions = [];
    mode = "passthrough";
    apply();
  };

  reset();
  return {
    setRegions(value: unknown) {
      const next = parseRegions(value, win.getContentBounds());
      if (!next) return;
      regions = next;
      apply();
    },
    setMode(next: ContextInspectorPointerMode) {
      mode = next;
      apply();
    },
    setVisible(next: boolean) {
      visible = next;
      if (!next) mode = "passthrough";
      stop();
      apply();
      if (next && platform === "win32") {
        timer = setInterval(apply, POINTER_POLL_MS);
        timer.unref();
      }
    },
    reset,
    dispose: stop,
  };
}
