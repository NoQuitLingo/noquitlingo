// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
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
    patchDesktopSettingsSnapshot: vi.fn(),
    saveDesktopSettingsSnapshot: vi.fn(),
  },
  initializeAuthBaseUrlFromSettings: vi.fn(),
  rememberDesktopLocalProfileForResourceUrls: vi.fn(),
}));

vi.mock("../api/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/auth")>()),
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
      <div data-testid="artifact-dir">
        {String(runtime.settings.dictionaryArtifactDir || "none")}
      </div>
      <button
        type="button"
        onClick={() =>
          void runtime.saveRuntimeSettings({ desktopRuntimeMode: "cloud" })
        }
      >
        Save cloud mode
      </button>
      <button
        type="button"
        onClick={() =>
          void runtime.chooseSelfHosted("https://self-hosted.example.com/api")
        }
      >
        Choose self-hosted
      </button>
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
    localStorage.clear();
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
    mocks.desktopBridge.patchDesktopSettingsSnapshot.mockResolvedValue(null);
    mocks.desktopBridge.saveDesktopSettingsSnapshot.mockResolvedValue(true);
  });

  it("patches only changed runtime fields and adopts the committed main-process snapshot", async () => {
    mocks.desktopBridge.loadDesktopSettingsSnapshot.mockResolvedValue({
      desktopRuntimeMode: "self-hosted",
      backendBaseUrl: "http://127.0.0.1:8000",
      dictionaryArtifactDir: "C:\\Dicts\\original",
      providerSettings: {
        ai: {
          mode: "local",
          provider: "ollama",
          endpointUrl: "http://127.0.0.1:11434",
          configured: true,
        },
      },
    });
    mocks.desktopBridge.getDesktopRuntimeInfo.mockResolvedValue({
      backendMode: "external",
      backendBaseUrl: "http://127.0.0.1:8000",
    });
    mocks.desktopBridge.patchDesktopSettingsSnapshot.mockResolvedValue({
      desktopRuntimeMode: "cloud",
      backendBaseUrl: "http://127.0.0.1:8000",
      dictionaryArtifactDir: "C:\\Dicts\\committed",
      providerSettings: {
        ai: {
          mode: "local",
          provider: "ollama",
          endpointUrl: "http://127.0.0.1:11434",
          configured: true,
        },
      },
    });

    renderRuntimeProvider();
    await waitFor(() =>
      expect(screen.getByTestId("loading")).toHaveTextContent("false"),
    );

    fireEvent.click(screen.getByRole("button", { name: "Save cloud mode" }));

    await waitFor(() =>
      expect(
        mocks.desktopBridge.patchDesktopSettingsSnapshot,
      ).toHaveBeenCalledWith({ desktopRuntimeMode: "cloud" }),
    );
    expect(
      mocks.desktopBridge.saveDesktopSettingsSnapshot,
    ).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByTestId("artifact-dir")).toHaveTextContent(
        "C:\\Dicts\\committed",
      ),
    );
    expect(screen.getByTestId("mode")).toHaveTextContent("cloud");
  });

  it("persists a first-run self-hosted backend for the login screen", async () => {
    mocks.desktopBridge.loadDesktopSettingsSnapshot.mockResolvedValue({
      desktopRuntimeMode: "unset",
      backendOverrideEnabled: false,
      backendBaseUrl: "",
    });
    mocks.desktopBridge.getDesktopRuntimeInfo.mockResolvedValue({
      backendMode: "external",
      backendBaseUrl: "http://127.0.0.1:8000",
    });
    mocks.desktopBridge.patchDesktopSettingsSnapshot.mockResolvedValue({
      desktopRuntimeMode: "self-hosted",
      backendOverrideEnabled: true,
      backendBaseUrl: "https://self-hosted.example.com",
      cloudSyncEnabled: true,
      localMergeRequired: false,
    });

    renderRuntimeProvider();
    await waitFor(() =>
      expect(screen.getByTestId("loading")).toHaveTextContent("false"),
    );

    fireEvent.click(screen.getByRole("button", { name: "Choose self-hosted" }));

    await waitFor(() => {
      expect(
        JSON.parse(localStorage.getItem("user_settings") || "{}"),
      ).toMatchObject({
        backendOverrideEnabled: true,
        backendBaseUrl: "https://self-hosted.example.com",
      });
    });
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
    expect(
      mocks.rememberDesktopLocalProfileForResourceUrls,
    ).toHaveBeenCalledWith(null);
  });
});
