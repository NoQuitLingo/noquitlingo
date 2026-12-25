// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  removeTasks: vi.fn(),
}));

vi.mock("@noquitlingo/shared/current-activity", () => ({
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

  it("withdraws task and Desktop admission without a browser audio worker", () => {
    const postMessage = vi.fn();
    const revokeAudiobookDownloadOwner = vi.fn().mockResolvedValue(true);
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { controller: { postMessage } },
    });
    Object.defineProperty(window, "noQuitLingoDesktop", {
      configurable: true,
      value: { revokeAudiobookDownloadOwner },
    });

    signalAudiobookOwnerRevocation("backend/account-a");

    expect(mocks.removeTasks).toHaveBeenCalledWith("backend/account-a");
    expect(postMessage).not.toHaveBeenCalled();
    expect(audiobookOwnerScopeHash("backend/account-a")).toMatch(
      /^[a-f0-9]{24}$/,
    );
    expect(revokeAudiobookDownloadOwner).toHaveBeenCalledWith({
      ownerScope: "backend/account-a",
    });
  });
});
