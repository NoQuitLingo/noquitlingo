import { beforeEach, describe, expect, it, vi } from "vitest";

const { api } = vi.hoisted(() => ({
  api: {
    getWordbooks: vi.fn(),
    importWordbook: vi.fn(),
    setWordbookActive: vi.fn(),
    deleteWordbook: vi.fn(),
    getActiveWordbookEntries: vi.fn(),
  },
}));

vi.mock("@noquitlingo/api", () => ({ userSettingsApi: api }));

import {
  deleteWordbook,
  getActiveWordbookEntries,
  getWordbooks,
  importWordbook,
  setWordbookActive,
} from "./userSettings";

describe("userSettings wordbook adapter", () => {
  beforeEach(() => vi.clearAllMocks());

  it("delegates the coordinated Wordbook interface to the shared API package", async () => {
    const file = new File(["Focus\nReview"], "core.txt", {
      type: "text/plain",
    });
    await getWordbooks();
    await importWordbook(file);
    const lifetime = "11111111-1111-4111-8111-111111111111";
    await setWordbookActive(1, lifetime, true);
    await getActiveWordbookEntries('W/"wordbooks-old"');
    await deleteWordbook(1, lifetime);

    expect(api.getWordbooks).toHaveBeenCalledOnce();
    expect(api.importWordbook).toHaveBeenCalledWith(file, "core.txt");
    expect(api.setWordbookActive).toHaveBeenCalledWith(1, lifetime, true);
    expect(api.getActiveWordbookEntries).toHaveBeenCalledWith(
      'W/"wordbooks-old"',
    );
    expect(api.deleteWordbook).toHaveBeenCalledWith(1, lifetime);
  });
});
