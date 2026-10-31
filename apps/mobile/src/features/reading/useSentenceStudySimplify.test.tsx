import {
  act,
  cleanupAsync,
  renderHook,
} from "@testing-library/react-native/pure";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSentenceStudySimplify } from "./useSentenceStudySimplify";

const fixture = vi.hoisted(() => ({
  options: vi.fn(),
  notice: vi.fn(),
  report: vi.fn(),
  streams: [] as Array<{
    url: string;
    options: unknown;
    listeners: Map<string, (event: any) => void>;
    close: ReturnType<typeof vi.fn>;
    removeAllEventListeners: ReturnType<typeof vi.fn>;
  }>,
}));
vi.mock("react-native-sse", () => ({
  default: class {
    listeners = new Map<string, (event: any) => void>();
    close = vi.fn();
    removeAllEventListeners = vi.fn(() => this.listeners.clear());
    constructor(
      public url: string,
      public options: unknown,
    ) {
      fixture.streams.push(this);
    }
    addEventListener(type: string, listener: (event: any) => void) {
      this.listeners.set(type, listener);
    }
  },
}));
vi.mock("@lumoralingo/store", () => ({
  useSettingsStore: (selector: (state: unknown) => unknown) =>
    selector({ learningLanguage: "en", explanationLocale: "zh-CN" }),
}));
vi.mock("../../lib/platform-init", () => ({
  getApiBaseUrl: () => "https://reader.test",
}));
vi.mock("../../lib/authenticatedSse", () => ({
  buildAuthenticatedSseOptions: fixture.options,
}));
vi.mock("../../components/ui/nativeNotice", () => ({
  showNativeNotice: fixture.notice,
}));
vi.mock("../../utils/mobileActionFailure", () => ({
  reportMobileActionFailure: fixture.report,
}));
let active = true;
const capture = () => () => active;
const params = {
  sentence: "Saved sentence.",
  simplify_type: "meaning",
  stage: 1,
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
beforeEach(() => {
  vi.clearAllMocks();
  fixture.streams.length = 0;
  active = true;
  fixture.options.mockResolvedValue({ method: "POST", headers: {} });
});
afterEach(async () => {
  await cleanupAsync();
});
describe("mobile Sentence Study stream ownership", () => {
  it("publishes chunks and closes the native connection on completion", async () => {
    const { result } = await renderHook(() =>
      useSentenceStudySimplify(capture),
    );
    const update = vi.fn();
    await act(async () => {
      await result.current.simplify(params, update);
    });
    const stream = fixture.streams[0];
    expect(stream.url).toBe("https://reader.test/api/sentence-study/simplify");
    expect(JSON.parse(fixture.options.mock.calls[0][0].body)).toMatchObject({
      sentence: params.sentence,
      explanation_locale: "zh-CN",
      workflow: "sentence_study",
    });
    await act(async () => {
      stream.listeners.get("message")!({
        data: JSON.stringify({ type: "chunk", content: "Simple." }),
      });
      stream.listeners.get("message")!({
        data: JSON.stringify({ type: "done", stage: 2 }),
      });
    });
    expect(result.current.simplifiedText).toBe("Simple.");
    expect(result.current.simplifyStage).toBe(2);
    expect(result.current.isSimplifying).toBe(false);
    expect(update).toHaveBeenLastCalledWith("Simple.", 2, true);
    expect(stream.close).toHaveBeenCalledTimes(1);
    expect(stream.listeners.size).toBe(0);
  });
  it.each(["unmount", "reset", "scope"])(
    "does not open a connection after late credentials and %s",
    async (retirement) => {
      const held = deferred<object>();
      fixture.options.mockReturnValueOnce(held.promise);
      const view = await renderHook(() => useSentenceStudySimplify(capture));
      let opening!: Promise<void>;
      await act(async () => {
        opening = view.result.current.simplify(params, vi.fn());
      });
      if (retirement === "unmount") await view.unmount();
      else
        await act(async () => {
          if (retirement === "reset") view.result.current.reset();
          else active = false;
        });
      await act(async () => {
        held.resolve({ headers: {} });
        await opening;
      });
      expect(fixture.streams).toHaveLength(0);
      expect(fixture.notice).not.toHaveBeenCalled();
    },
  );
  it("a replaced request cannot open after its replacement has already started", async () => {
    const held = deferred<object>();
    fixture.options.mockReturnValueOnce(held.promise);
    const { result } = await renderHook(() =>
      useSentenceStudySimplify(capture),
    );
    let first!: Promise<void>;
    await act(async () => {
      first = result.current.simplify(params, vi.fn());
    });
    await act(async () => {
      await result.current.simplify({ ...params, stage: 2 }, vi.fn());
    });
    await act(async () => {
      held.resolve({ headers: {} });
      await first;
    });
    expect(fixture.streams).toHaveLength(1);
    expect(result.current.simplifyStage).toBe(0);
    expect(result.current.displayStage).toBe(2);
  });
  it("ignores already-queued old callbacks after reset or unmount", async () => {
    const view = await renderHook(() => useSentenceStudySimplify(capture));
    const update = vi.fn();
    await act(async () => {
      await view.result.current.simplify(params, update);
    });
    const first = fixture.streams[0],
      oldMessage = first.listeners.get("message")!;
    await act(async () => {
      view.result.current.reset();
    });
    await act(async () => {
      oldMessage({
        data: JSON.stringify({ type: "chunk", content: "Retired." }),
      });
    });
    expect(view.result.current.simplifiedText).toBe("");
    expect(update).not.toHaveBeenCalled();
    expect(first.close).toHaveBeenCalledTimes(1);
    await act(async () => {
      await view.result.current.simplify(params, update);
    });
    const second = fixture.streams[1],
      oldError = second.listeners.get("error")!;
    await view.unmount();
    oldError({ type: "error", message: "private provider data" });
    expect(second.close).toHaveBeenCalledTimes(1);
    expect(fixture.notice).not.toHaveBeenCalled();
  });
  it("closes an active error stream and reports safe feedback without raw provider data", async () => {
    const { result } = await renderHook(() =>
      useSentenceStudySimplify(capture),
    );
    await act(async () => {
      await result.current.simplify(params, vi.fn());
    });
    const stream = fixture.streams[0];
    await act(async () => {
      stream.listeners.get("error")!({
        type: "error",
        message: "private provider data",
      });
    });
    expect(result.current.isSimplifying).toBe(false);
    expect(stream.close).toHaveBeenCalledTimes(1);
    expect(fixture.notice).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(fixture.notice.mock.calls)).not.toContain(
      "private provider data",
    );
    expect(JSON.stringify(fixture.report.mock.calls)).not.toContain(
      "private provider data",
    );
  });
  it("preserves partial output without completing a denied stage", async () => {
    const { result } = await renderHook(() =>
      useSentenceStudySimplify(capture),
    );
    await act(async () => {
      await result.current.simplify(params, vi.fn());
    });
    const stream = fixture.streams[0];
    await act(async () => {
      stream.listeners.get("message")!({
        data: JSON.stringify({ type: "chunk", content: "Useful partial." }),
      });
      stream.listeners.get("message")!({
        data: JSON.stringify({ type: "error", code: "usage.quota_exhausted" }),
      });
    });
    expect(result.current.simplifiedText).toBe("Useful partial.");
    expect(result.current.simplifyStage).toBe(0);
    expect(fixture.notice).toHaveBeenCalledWith(
      expect.objectContaining({
        message: { id: "errors:usage.quotaExhausted" },
      }),
    );
    await act(async () => {
      await result.current.simplify(params, vi.fn());
    });
    expect(result.current.simplifiedText).toBe("Useful partial.");
    expect(result.current.simplifyStage).toBe(0);
  });
  it("settles an opening failure with safe retry feedback", async () => {
    fixture.options.mockRejectedValueOnce(
      new Error("private credentials failure"),
    );
    const { result } = await renderHook(() =>
      useSentenceStudySimplify(capture),
    );
    await act(async () => {
      await result.current.simplify(params, vi.fn());
    });
    expect(result.current.isSimplifying).toBe(false);
    expect(fixture.streams).toHaveLength(0);
    expect(fixture.notice).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(fixture.notice.mock.calls)).not.toContain(
      "private credentials",
    );
  });
});
