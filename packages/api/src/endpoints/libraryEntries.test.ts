import { describe, expect, it, vi } from "vitest";

const apiDelete = vi.hoisted(() => vi.fn());
vi.mock("../auth", () => ({ apiDelete }));

import { libraryEntriesApi } from "./libraryEntries";

it.each(["reading", "comic", "audiobook"] as const)(
  "removes only the current account's %s entry through authenticated transport",
  async (kind) => {
    const signal = new AbortController().signal;
    const result = {
      kind,
      item_id: "book/one",
      status: "removed",
      learning_data_retained: true,
    };
    apiDelete.mockResolvedValueOnce(result);
    expect(await libraryEntriesApi.remove(kind, "book/one", { signal })).toBe(
      result,
    );
    expect(apiDelete).toHaveBeenLastCalledWith(
      `/api/content/library-entries/${kind}/book%2Fone`,
      { signal },
    );
  },
);

describe("failure", () => {
  it("preserves denial instead of trying global asset removal", async () => {
    const denied = new Error("denied");
    apiDelete.mockRejectedValueOnce(denied);
    await expect(libraryEntriesApi.remove("reading", "book")).rejects.toBe(
      denied,
    );
  });
});
