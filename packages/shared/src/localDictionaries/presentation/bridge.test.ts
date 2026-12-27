import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
const bridge = readFileSync(new URL("./bridge.js", import.meta.url), "utf8");
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
function mount() {
  const events = new Map<string, () => void>();
  const viewportEvents = new Map<string, () => void>();
  let resolveFonts!: () => void;
  const fonts = new Promise<void>((resolve) => {
    resolveFonts = resolve;
  });
  const viewport = {
    complete: false,
    loading: "lazy",
    getBoundingClientRect: () => ({ top: 10, bottom: 50 }),
    addEventListener: (type: string, cb: () => void) =>
      viewportEvents.set(type, cb),
    decode: vi.fn(async () => undefined),
  };
  const below = {
    ...viewport,
    getBoundingClientRect: () => ({ top: 2000, bottom: 2200 }),
  };
  const removeAttribute = vi.fn();
  const postMessage = vi.fn();
  const window = {
    innerHeight: 600,
    parent: { postMessage },
    addEventListener: (type: string, cb: () => void) => events.set(type, cb),
  };
  const document = {
    currentScript: {
      getAttribute: (key: string) =>
        (
          ({
            "data-presentation": "viewer",
            "data-capability": "owned",
            "data-assets": "noquitlingo-dictionary://assets/owned/asset/",
          }) as Record<string, string>
        )[key],
    },
    documentElement: { removeAttribute },
    getElementById: () => ({}),
    images: [viewport, below],
    fonts: { ready: fonts },
    addEventListener: (type: string, cb: () => void) => events.set(type, cb),
  };
  runInNewContext(bridge, {
    window,
    document,
    Promise,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (cb: () => void) => cb(),
  });
  events.get("DOMContentLoaded")!();
  return {
    events,
    viewportEvents,
    viewport,
    below,
    resolveFonts,
    removeAttribute,
    postMessage,
  };
}
afterEach(() => vi.useRealTimers());
describe("dictionary first visible paint", () => {
  it("reveals once after first-viewport decoding and fonts, without loading the rest of the entry", async () => {
    vi.useFakeTimers();
    const h = mount();
    expect(h.viewport.loading).toBe("eager");
    expect(h.below.loading).toBe("lazy");
    h.viewportEvents.get("load")!();
    await flush();
    expect(h.removeAttribute).not.toHaveBeenCalled();
    h.resolveFonts();
    await flush();
    expect(h.viewport.decode).toHaveBeenCalledTimes(1);
    expect(h.removeAttribute).toHaveBeenCalledWith("data-ld-pending");
    expect(h.postMessage).toHaveBeenCalledTimes(1);
    expect(h.postMessage).toHaveBeenCalledWith(
      { type: "ready", presentationId: "viewer", capability: "owned" },
      "*",
    );
    vi.advanceTimersByTime(2500);
    expect(h.postMessage).toHaveBeenCalledTimes(1);
  });
  it("reveals usable text after a bounded wait and never publishes a retired viewer", async () => {
    vi.useFakeTimers();
    const h = mount();
    vi.advanceTimersByTime(1999);
    expect(h.removeAttribute).not.toHaveBeenCalled();
    expect(h.postMessage).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(h.removeAttribute).toHaveBeenCalledTimes(1);
    h.resolveFonts();
    h.viewportEvents.get("load")!();
    await flush();
    expect(h.postMessage).toHaveBeenCalledTimes(1);
    const retired = mount();
    retired.events.get("pagehide")!();
    retired.resolveFonts();
    retired.viewportEvents.get("error")!();
    await flush();
    vi.advanceTimersByTime(2500);
    expect(retired.removeAttribute).not.toHaveBeenCalled();
    expect(retired.postMessage).not.toHaveBeenCalled();
  });
});
