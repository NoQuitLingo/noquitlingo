// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  removeTasks: vi.fn(),
}));

vi.mock("@lumoralingo/shared/current-activity", () => ({
  removeAudiobookBackgroundTasksForOwner: mocks.removeTasks,
}));

import {
  audiobookOwnerScopeHash,
  signalAudiobookOwnerRevocation,
} from "./audiobookOwnerFence";

describe("audiobook owner fence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("withdraws task, service-worker, and Desktop admission for the old owner", () => {
    const postMessage = vi.fn();
    const revokeAudiobookDownloadOwner = vi.fn().mockResolvedValue(true);
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { controller: { postMessage } },
    });
    Object.defineProperty(window, "lumoraDesktop", {
      configurable: true,
      value: { revokeAudiobookDownloadOwner },
    });

    signalAudiobookOwnerRevocation("backend/account-a");

    expect(mocks.removeTasks).toHaveBeenCalledWith("backend/account-a");
    expect(postMessage).toHaveBeenCalledWith({
      type: "LUMORA_AUDIOBOOK_OWNER_REVOKE",
      scopeHash: audiobookOwnerScopeHash("backend/account-a"),
    });
    expect(revokeAudiobookDownloadOwner).toHaveBeenCalledWith({
      ownerScope: "backend/account-a",
    });
  });
});
