import * as React from "react";
// @ts-expect-error react-test-renderer types are not installed in this workspace.
import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apiGet, apiPost, authFetch } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  authFetch: vi.fn(),
}));

vi.mock("@lumoralingo/api", () => ({
  apiGet,
  apiPost,
  authFetch,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

import { useWordExplainer } from "./useWordExplainer";

const flushPromises = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

afterEach(() => {
  vi.useRealTimers();
});

describe("useWordExplainer lookup logging", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiGet.mockResolvedValue({ found: false });
    apiPost.mockResolvedValue({ id: 99 });
    authFetch.mockResolvedValue(new Response("", { status: 200 }));
  });

  it("can open lookup data without posting a global vocabulary log", async () => {
    const onLookupLogged = vi.fn();
    let hook!: ReturnType<typeof useWordExplainer>;

    function Harness() {
      hook = useWordExplainer({ logLookups: false, onLookupLogged });
      return null;
    }

    await act(async () => {
      create(<Harness />);
    });

    act(() => {
      hook.handleWordClick("Sanitized", "The text was sanitized.", undefined, {
        sourceType: "epub",
        sourceId: "epub:book:0",
      });
    });
    await act(async () => {
      await flushPromises();
    });

    expect(apiPost).not.toHaveBeenCalledWith(
      "/api/vocabulary/log",
      expect.anything(),
    );
    expect(apiGet).toHaveBeenCalledWith("/api/dictionary/ldoce/sanitized");
    expect(onLookupLogged).toHaveBeenCalledWith(
      expect.objectContaining({
        id: undefined,
        selectedText: "sanitized",
        sourceType: "epub",
        sourceId: "epub:book:0",
      }),
    );
  });

  it("keeps global vocabulary logging enabled by default", async () => {
    let hook!: ReturnType<typeof useWordExplainer>;

    function Harness() {
      hook = useWordExplainer();
      return null;
    }

    await act(async () => {
      create(<Harness />);
    });

    act(() => {
      hook.handleWordClick("Clarity", "Clarity matters.");
    });
    await act(async () => {
      await flushPromises();
    });

    expect(apiPost).toHaveBeenCalledWith("/api/vocabulary/log", {
      word: "clarity",
      context_sentence: "Clarity matters.",
      source_type: "sentence_study",
      source_id: undefined,
    });
  });

  it("marks deferred dictionary lookups as inspecting before the timer fires", async () => {
    vi.useFakeTimers();
    let hook!: ReturnType<typeof useWordExplainer>;

    function Harness() {
      hook = useWordExplainer({
        deferDictionaryLookup: true,
        dictionaryLookupDelayMs: 350,
      });
      return null;
    }

    await act(async () => {
      create(<Harness />);
    });

    await act(async () => {
      hook.handleWordClick("Hello", "Hello from OCR.");
      await flushPromises();
    });

    expect(hook.isInspecting).toBe(true);
    expect(apiGet).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(350);
      await flushPromises();
    });

    expect(apiGet).toHaveBeenCalledWith("/api/dictionary/ldoce/hello");
  });

  it("publishes dictionary data before lookup completion clears inspecting", async () => {
    let finishLog!: (value: { id: number }) => void;
    apiGet.mockResolvedValue({ found: true, definitions: ["hello"] });
    apiPost.mockReturnValue(
      new Promise((resolve) => {
        finishLog = resolve;
      }),
    );
    let hook!: ReturnType<typeof useWordExplainer>;

    function Harness() {
      hook = useWordExplainer();
      return null;
    }

    await act(async () => {
      create(<Harness />);
    });

    await act(async () => {
      hook.handleWordClick("Hello", "Hello from OCR.");
      await flushPromises();
    });

    expect(hook.inspectorData?.found).toBe(true);
    expect(hook.isInspecting).toBe(true);

    await act(async () => {
      finishLog({ id: 100 });
      await flushPromises();
    });

    expect(hook.inspectorData?.found).toBe(true);
    expect(hook.isInspecting).toBe(false);
  });

  it("uses freshly supplied adjacent context without starting a duplicate explanation stream", async () => {
    const streamExplanation = vi.fn().mockResolvedValue(undefined);
    let hook!: ReturnType<typeof useWordExplainer>;

    function Harness() {
      hook = useWordExplainer({ streamExplanation, logLookups: false });
      return null;
    }

    await act(async () => {
      create(<Harness />);
    });

    await act(async () => {
      hook.setExtraContext({
        prevSentence: "Obsession is motivation's poltergeist.",
        nextSentence: "The reason obsession is powerful is simple.",
      });
      hook.handleWordClick(
        "toxic ex",
        "A toxic ex can be destructive.",
      );
      await flushPromises();
    });

    expect(streamExplanation).toHaveBeenCalledTimes(1);
    expect(streamExplanation).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "toxic ex",
        sentence: "A toxic ex can be destructive.",
        prev_sentence: "Obsession is motivation's poltergeist.",
        next_sentence: "The reason obsession is powerful is simple.",
      }),
      expect.anything(),
    );
  });
});
