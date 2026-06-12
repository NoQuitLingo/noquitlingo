import * as React from "react";
// @ts-expect-error react-test-renderer types are not installed in this workspace.
import { act, create } from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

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
});
