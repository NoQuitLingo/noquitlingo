// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DesktopRuntimeProvider,
  useDesktopRuntime,
} from "./DesktopRuntimeContext";

const mocks = vi.hoisted(() => ({
  desktopBridge: {
    ensureDesktopLocalProfile: vi.fn(),
    getDesktopLocalProfile: vi.fn(),
    getDesktopRuntimeInfo: vi.fn(),
    isDesktopRuntime: vi.fn(),
    loadDesktopSettingsSnapshot: vi.fn(),
    saveDesktopSettingsSnapshot: vi.fn(),
  },
  initializeAuthBaseUrlFromSettings: vi.fn(),
  rememberDesktopLocalProfileForResourceUrls: vi.fn(),
}));

vi.mock("../api/auth", () => ({
  initializeAuthBaseUrlFromSettings: mocks.initializeAuthBaseUrlFromSettings,
}));

vi.mock("../utils/desktopBridge", () => mocks.desktopBridge);

vi.mock("../utils/mediaUrl", () => ({
  rememberDesktopLocalProfileForResourceUrls:
    mocks.rememberDesktopLocalProfileForResourceUrls,
}));

function Probe() {
  const runtime = useDesktopRuntime();
  return (
    <div>
      <div data-testid="loading">{String(runtime.loading)}</div>
      <div data-testid="mode">{runtime.desktopRuntimeMode}</div>
      <div data-testid="profile">
        {runtime.localProfile?.localProfileId || "none"}
      </div>
    </div>
  );
}

function renderRuntimeProvider() {
  return render(
    <DesktopRuntimeProvider>
      <Probe />
    </DesktopRuntimeProvider>,
  );
}

describe("DesktopRuntimeProvider", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.desktopBridge.isDesktopRuntime.mockReturnValue(true);
    mocks.desktopBridge.getDesktopLocalProfile.mockResolvedValue({
      localProfileId: "local-profile-1",
      displayName: "Local Profile",
    });
    mocks.desktopBridge.ensureDesktopLocalProfile.mockResolvedValue({
      localProfileId: "local-profile-1",
      displayName: "Local Profile",
    });
    mocks.desktopBridge.saveDesktopSettingsSnapshot.mockResolvedValue(true);
  });

  it("does not treat stale local-only settings as a local session when Desktop uses an external backend", async () => {
    mocks.desktopBridge.loadDesktopSettingsSnapshot.mockResolvedValue({
      desktopRuntimeMode: "local-only",
      backendOverrideEnabled: false,
      backendBaseUrl: "",
    });
    mocks.desktopBridge.getDesktopRuntimeInfo.mockResolvedValue({
      backendMode: "external",
      backendBaseUrl: "http://127.0.0.1:8000",
    });

    renderRuntimeProvider();

    await waitFor(() =>
      expect(screen.getByTestId("loading")).toHaveTextContent("false"),
    );
    expect(screen.getByTestId("mode")).toHaveTextContent("self-hosted");
    expect(screen.getByTestId("profile")).toHaveTextContent("none");
    expect(mocks.desktopBridge.getDesktopLocalProfile).not.toHaveBeenCalled();
    expect(mocks.rememberDesktopLocalProfileForResourceUrls).toHaveBeenCalledWith(
      null,
    );
  });
});
