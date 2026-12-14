import { afterEach, expect, it, vi } from "vitest";
import { apiPut, authService } from "../auth";
import { subscribeApiMutations } from "../apiMutations";
import { lexicalMasteryApi } from "./lexical-mastery";

vi.mock("../auth", async (original) => ({
  ...(await original<typeof import("../auth")>()),
  apiPut: vi.fn(),
}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const input = {
  text: "Figure  Out",
  learning_language: "en",
  item_type: "phrase",
  mastered: true,
  operation_id: "mastery:retry-1",
} as const;
const receipt = {
  canonical_text: "figure out",
  learning_language: "en",
  item_type: "phrase",
  mastered: true,
  operation_id: input.operation_id,
};
it("keeps the original text and stable ID, notifying only after an exact receipt", async () => {
  vi.spyOn(authService, "getSessionScope").mockReturnValue("account");
  const changed = vi.fn(),
    unsubscribe = subscribeApiMutations(changed);
  try {
    for (const mismatch of [
      { learning_language: "fr" },
      { operation_id: "wrong" },
      { item_type: "word" },
      { canonical_text: "other" },
      { mastered: false },
    ]) {
      vi.mocked(apiPut).mockResolvedValueOnce({ ...receipt, ...mismatch });
      await expect(lexicalMasteryApi.set(input)).rejects.toMatchObject({
        status: 502,
      });
    }
    expect(changed).not.toHaveBeenCalled();
    vi.mocked(apiPut).mockResolvedValueOnce(receipt);
    await expect(lexicalMasteryApi.set(input)).resolves.toEqual(receipt);
    expect(apiPut).toHaveBeenLastCalledWith("/api/vocabulary/mastery", input, {
      mutationNotification: "none",
    });
    expect(changed).toHaveBeenCalledOnce();
  } finally {
    unsubscribe();
  }
});

it("refuses a mismatched lexical kind before submitting", async () => {
  await expect(
    lexicalMasteryApi.set({ ...input, item_type: "word" }),
  ).rejects.toMatchObject({ status: 422 });
  expect(apiPut).not.toHaveBeenCalled();
});
