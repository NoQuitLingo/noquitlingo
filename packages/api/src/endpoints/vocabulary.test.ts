import { afterEach, describe, expect, it, vi } from "vitest";
import { apiPost, apiGet, authService } from "../auth";
import { subscribeApiMutations } from "../apiMutations";
import { bindLocalLearningAccess } from "./local-learning";
import { vocabularyApi } from "./vocabulary";

vi.mock("../auth", async (original) => ({
  ...(await original<typeof import("../auth")>()),
  apiPost: vi.fn(),
  apiGet: vi.fn(),
}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const input = {
  operation_id: "original-command",
  learning_language: "en",
  content_language: "en-GB",
  word: "Look  Up",
  item_type: "phrase",
  source_type: "epub",
  source_id: "epub:book:3",
  content_revision: "revision-a",
  sentence_index: 4,
  context_sentence: "Look  Up the word.",
} as const;
const receipt = {
  operation_id: input.operation_id,
  learning_language: "en",
  item_type: "phrase",
  canonical_text: "look up",
  status: "logged",
  id: 3,
  lookup_count: 1,
  first_looked_up_at: "2026-12-12T00:00:00Z",
  last_looked_up_at: "2026-12-12T00:00:00Z",
};

describe("vocabulary transport", () => {
  it("notifies the initiating account only after a matching direct receipt", async () => {
    vi.spyOn(authService, "getSessionScope").mockReturnValue("account");
    const notify = vi.fn();
    const stop = subscribeApiMutations(notify);
    try {
      for (const wrong of [
        { operation_id: "other" },
        { learning_language: "fr" },
        { item_type: "word" },
        { canonical_text: "look" },
      ]) {
        vi.mocked(apiPost).mockResolvedValueOnce({ ...receipt, ...wrong });
        await expect(vocabularyApi.logLookup(input)).rejects.toMatchObject({
          status: 502,
        });
      }
      expect(notify).not.toHaveBeenCalled();
      vi.mocked(apiPost).mockResolvedValueOnce(receipt);
      await expect(vocabularyApi.logLookup(input)).resolves.toEqual(receipt);
      expect(apiPost).toHaveBeenLastCalledWith("/api/vocabulary/log", input, {
        mutationNotification: "none",
      });
      expect(notify).toHaveBeenCalledExactlyOnceWith({
        scope: "account",
        method: "POST",
        path: "/api/vocabulary/log",
      });
    } finally {
      stop();
    }
  });
  it("rejects unsupported content and inconsistent lexical types before posting", async () => {
    await expect(
      vocabularyApi.logLookup({ ...input, content_language: "es-MX" }),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      vocabularyApi.logLookup({ ...input, item_type: "word" }),
    ).rejects.toMatchObject({ status: 422 });
    expect(apiPost).not.toHaveBeenCalled();
  });
  it("leaves the outer local owner as the sole claimant of a reading lookup", async () => {
    const save = vi
      .fn()
      .mockResolvedValue({ status: "saved-local", operation_id: "local" });
    const stop = bindLocalLearningAccess({
      save,
      read: vi.fn(),
      session: vi.fn(),
      start: vi.fn(),
    });
    try {
      await vocabularyApi.logLookup(input);
      const { operation_id, content_revision, ...value } = input;
      expect(save).toHaveBeenCalledWith(
        "study",
        input.source_id,
        { type: "reading.lookup", value },
        { content_revision, learning_language: "en" },
      );
      expect(apiPost).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });
  it("rejects history for a different identity", async () => {
    vi.mocked(apiGet).mockResolvedValueOnce([
      { ...receipt, learning_language: "fr", context_sentence: "example" },
    ]);
    await expect(
      vocabularyApi.getContexts("Look up", { learningLanguage: "en" }),
    ).rejects.toMatchObject({ status: 502 });
    expect(apiGet).toHaveBeenCalledWith(
      "/api/vocabulary/contexts?word=Look+up&learning_language=en&item_type=phrase",
    );
  });
});
