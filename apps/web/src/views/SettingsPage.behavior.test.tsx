import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import SettingsPage from "./SettingsPage";
import { shouldShowStorybookOpener } from "./settingsStorybookOpener";

const settingsMocks = vi.hoisted(() => ({
  updateSetting: vi.fn(),
  getWordbooks: vi.fn(),
  getActiveWordbookWords: vi.fn(),
  createWordbook: vi.fn(),
  deleteWordbook: vi.fn(),
  importWordsToWordbook: vi.fn(),
  setActiveWordbooks: vi.fn(),
  getDesktopRuntimeInfo: vi.fn(),
  getDesktopSystemPath: vi.fn(),
  pickDesktopDirectory: vi.fn(),
  openDesktopLogDirectory: vi.fn(),
  exportDesktopDiagnosticsBundle: vi.fn(),
}));

vi.mock("../components/layout/AppTopNav", () => ({
  default: () => <nav aria-label="App navigation" />,
}));

vi.mock("../context/GlobalContext", () => ({
  useGlobalState: () => ({
    state: {
      settings: {
        autoPronounce: true,
        autoAddLookupToReview: false,
        markerModePrefetchExplanation: false,
        podcastSpeed: 1,
        podcastProxyPlaybackEnabled: false,
        podcastKeymapMode: "standard",
        focusListeningQuickMarkEnabled: false,
        unclearMarkAutoReplayCount: 0,
        focusListeningTranscriptRevealOnDemand: false,
        backendOverrideEnabled: false,
        realtimeCaptionProvider: "",
        realtimeCaptionWsUrl: "",
        transcriptionRemoteUrl: "",
        desktopContentDownloadDir: "",
      },
    },
    actions: {
      updateSetting: settingsMocks.updateSetting,
    },
  }),
}));

vi.mock("../api/userSettings", () => ({
  createWordbook: settingsMocks.createWordbook,
  deleteWordbook: settingsMocks.deleteWordbook,
  getActiveWordbookWords: settingsMocks.getActiveWordbookWords,
  getWordbooks: settingsMocks.getWordbooks,
  importWordsToWordbook: settingsMocks.importWordsToWordbook,
  setActiveWordbooks: settingsMocks.setActiveWordbooks,
}));

vi.mock("../utils/desktopBridge", () => ({
  exportDesktopDiagnosticsBundle: settingsMocks.exportDesktopDiagnosticsBundle,
  getDesktopRuntimeInfo: settingsMocks.getDesktopRuntimeInfo,
  getDesktopSystemPath: settingsMocks.getDesktopSystemPath,
  pickDesktopDirectory: settingsMocks.pickDesktopDirectory,
  openDesktopLogDirectory: settingsMocks.openDesktopLogDirectory,
}));

function renderSettingsPage() {
  return render(
    <MemoryRouter>
      <SettingsPage />
    </MemoryRouter>,
  );
}

describe("SettingsPage Storybook opener", () => {
  beforeEach(() => {
    settingsMocks.updateSetting.mockReset();
    settingsMocks.getWordbooks.mockReset();
    settingsMocks.getActiveWordbookWords.mockReset();
    settingsMocks.createWordbook.mockReset();
    settingsMocks.deleteWordbook.mockReset();
    settingsMocks.importWordsToWordbook.mockReset();
    settingsMocks.setActiveWordbooks.mockReset();
    settingsMocks.getDesktopRuntimeInfo.mockReset();
    settingsMocks.getDesktopSystemPath.mockReset();
    settingsMocks.pickDesktopDirectory.mockReset();
    settingsMocks.openDesktopLogDirectory.mockReset();
    settingsMocks.exportDesktopDiagnosticsBundle.mockReset();

    settingsMocks.getWordbooks.mockResolvedValue({ items: [] });
    settingsMocks.getActiveWordbookWords.mockResolvedValue({ words: [] });
    settingsMocks.getDesktopRuntimeInfo.mockResolvedValue(null);
    settingsMocks.getDesktopSystemPath.mockResolvedValue("");
    vi.restoreAllMocks();
  });

  it("shows the Storybook opener in Vite dev mode", async () => {
    renderSettingsPage();

    expect(
      await screen.findByRole("button", { name: /open design system/i }),
    ).toBeInTheDocument();
  });

  it("hides the Storybook opener when Vite dev mode is disabled", () => {
    expect(shouldShowStorybookOpener({ DEV: false })).toBe(false);
  });

  it("opens local Web Storybook in a noopener tab", async () => {
    const user = userEvent.setup();
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);

    renderSettingsPage();
    await user.click(
      await screen.findByRole("button", { name: /open design system/i }),
    );

    await waitFor(() => {
      expect(openSpy).toHaveBeenCalledWith(
        "http://localhost:6006",
        "_blank",
        "noopener,noreferrer",
      );
    });
  });

  it("positions upward dropdowns near their trigger instead of the viewport top", async () => {
    const user = userEvent.setup();
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      value: 600,
    });
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 390,
    });

    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function getMockRect(this: HTMLElement) {
        if (this.getAttribute("aria-haspopup") === "listbox") {
          return {
            x: 100,
            y: 500,
            top: 500,
            right: 340,
            bottom: 540,
            left: 100,
            width: 240,
            height: 40,
            toJSON: () => ({}),
          } as DOMRect;
        }

        if (String(this.className).includes("fixed")) {
          return {
            x: 100,
            y: 272,
            top: 272,
            right: 340,
            bottom: 496,
            left: 100,
            width: 240,
            height: 224,
            toJSON: () => ({}),
          } as DOMRect;
        }

        return {
          x: 0,
          y: 0,
          top: 0,
          right: 0,
          bottom: 0,
          left: 0,
          width: 0,
          height: 0,
          toJSON: () => ({}),
        } as DOMRect;
      },
    );

    renderSettingsPage();

    await user.click(
      await screen.findByRole("button", { name: /0 \(mark only\)/i }),
    );

    const option = await screen.findByRole("button", { name: /1 loop/i });
    const menu = option.closest(".fixed") as HTMLElement | null;

    expect(menu).not.toBeNull();
    await waitFor(() => {
      expect(Number.parseFloat(menu?.style.top || "0")).toBeCloseTo(272);
    });
  });
});
