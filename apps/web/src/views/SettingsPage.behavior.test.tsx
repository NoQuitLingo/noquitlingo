import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import SettingsPage from "./SettingsPage";
import { shouldShowStorybookOpener } from "./settingsStorybookOpener";

const settingsMocks = vi.hoisted(() => ({
  globalSettings: {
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
    enabledDictionarySourceIds: undefined as string[] | undefined,
    desktopContentDownloadDir: "",
  },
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
  dictionaryListSources: vi.fn(),
  dictionaryGetLocalImportCapabilities: vi.fn(),
  dictionaryPlanLocalImport: vi.fn(),
  dictionaryStartLocalImportJob: vi.fn(),
  dictionaryListLocalImportJobs: vi.fn(),
  dictionaryCancelLocalImportJob: vi.fn(),
  dictionaryRetryLocalImportJob: vi.fn(),
}));

vi.mock("../components/layout/AppTopNav", () => ({
  default: () => <nav aria-label="App navigation" />,
}));

vi.mock("../components/layout/AccountMenu", () => ({
  AccountMenu: () => <div>Account manager</div>,
}));

vi.mock("../context/GlobalContext", () => ({
  useGlobalState: () => ({
    state: {
      settings: settingsMocks.globalSettings,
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

vi.mock("@lumoralingo/api", () => ({
  dictionaryApi: {
    listSources: settingsMocks.dictionaryListSources,
    getLocalImportCapabilities:
      settingsMocks.dictionaryGetLocalImportCapabilities,
    planLocalImport: settingsMocks.dictionaryPlanLocalImport,
    startLocalImportJob: settingsMocks.dictionaryStartLocalImportJob,
    listLocalImportJobs: settingsMocks.dictionaryListLocalImportJobs,
    cancelLocalImportJob: settingsMocks.dictionaryCancelLocalImportJob,
    retryLocalImportJob: settingsMocks.dictionaryRetryLocalImportJob,
  },
}));

function renderSettingsPage() {
  return render(
    <MemoryRouter>
      <SettingsPage />
    </MemoryRouter>,
  );
}

function createDictionaryImportCapabilities(
  overrides: Record<string, unknown> = {},
) {
  return {
    enabled: false,
    available: false,
    mode: "server-side",
    profile: "unknown",
    reason_code: "local_import_disabled",
    message: "Local dictionary import is disabled.",
    allowed_roots_configured: false,
    allowed_roots: [],
    root_statuses: [],
    can_scan_server_paths: false,
    can_build_runtime_artifacts: false,
    artifact_dir: "",
    output_root: "",
    work_dir: "",
    output_root_writable: false,
    work_dir_writable: false,
    max_concurrent_jobs: 0,
    ...overrides,
  };
}

describe("SettingsPage Storybook opener", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    settingsMocks.globalSettings = {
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
      enabledDictionarySourceIds: undefined,
      desktopContentDownloadDir: "",
    };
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
    settingsMocks.dictionaryListSources.mockReset();
    settingsMocks.dictionaryGetLocalImportCapabilities.mockReset();
    settingsMocks.dictionaryPlanLocalImport.mockReset();
    settingsMocks.dictionaryStartLocalImportJob.mockReset();
    settingsMocks.dictionaryListLocalImportJobs.mockReset();
    settingsMocks.dictionaryCancelLocalImportJob.mockReset();
    settingsMocks.dictionaryRetryLocalImportJob.mockReset();

    settingsMocks.getWordbooks.mockResolvedValue({ items: [] });
    settingsMocks.getActiveWordbookWords.mockResolvedValue({ words: [] });
    settingsMocks.getDesktopRuntimeInfo.mockResolvedValue(null);
    settingsMocks.getDesktopSystemPath.mockResolvedValue("");
    settingsMocks.dictionaryListSources.mockResolvedValue({ items: [] });
    settingsMocks.dictionaryGetLocalImportCapabilities.mockResolvedValue(
      createDictionaryImportCapabilities(),
    );
    settingsMocks.dictionaryListLocalImportJobs.mockResolvedValue([]);
  });

  it("shows account management inside settings for mobile web", async () => {
    renderSettingsPage();

    expect(await screen.findByText("Account manager")).toBeInTheDocument();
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

  it("defaults active dictionaries to free sources before local sources", async () => {
    settingsMocks.dictionaryListSources.mockResolvedValue({
      items: [
        {
          source_id: "local_collins",
          display_name: "Local Collins",
          kind: "local",
          format: "legacy-sqlite-structured",
          capabilities: ["entry"],
          status: "ready",
          entry_count: 10,
          artifact_version: 1,
          license: { redistributable: false },
        },
        {
          source_id: "local_ldoce",
          display_name: "Local LDOCE",
          kind: "local",
          format: "legacy-sqlite-structured",
          capabilities: ["entry"],
          status: "ready",
          entry_count: 10,
          artifact_version: 1,
          license: { redistributable: false },
        },
        {
          source_id: "free_ecdict",
          display_name: "Free ECDICT",
          kind: "free",
          format: "ecdict",
          capabilities: ["entry"],
          status: "ready",
          entry_count: 10,
          artifact_version: 1,
          license: { redistributable: true },
        },
        {
          source_id: "free_wiktextract_en",
          display_name: "Wiktextract",
          kind: "free",
          format: "wiktextract",
          capabilities: ["entry"],
          status: "ready",
          entry_count: 10,
          artifact_version: 1,
          license: { redistributable: true },
        },
      ],
    });

    const { container } = renderSettingsPage();

    expect(await screen.findByText("free_ecdict")).toBeInTheDocument();
    expect(screen.queryByText(/querying/i)).not.toBeInTheDocument();
    expect(
      screen.queryByText(/loaded \d+ dictionary sources?/i),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^refresh$/i }),
    ).not.toBeInTheDocument();
    expect(
      container.querySelector(".min-h-5.text-xs.text-text-muted"),
    ).not.toBeInTheDocument();

    expect(
      screen.getByRole("checkbox", {
        name: /local collins dictionary source/i,
      }),
    ).toHaveAttribute("aria-checked", "false");
    expect(
      screen.getByRole("checkbox", {
        name: /free ecdict dictionary source/i,
      }),
    ).toHaveAttribute("aria-checked", "true");
  });

  it("delays dictionary checkbox saves as an explicit source list", async () => {
    settingsMocks.dictionaryListSources.mockResolvedValue({
      items: [
        {
          source_id: "local_collins",
          display_name: "Local Collins",
          kind: "local",
          format: "legacy-sqlite-structured",
          capabilities: ["entry"],
          status: "ready",
          entry_count: 10,
          artifact_version: 1,
          license: { redistributable: false },
        },
        {
          source_id: "free_ecdict",
          display_name: "Free ECDICT",
          kind: "free",
          format: "ecdict",
          capabilities: ["entry"],
          status: "ready",
          entry_count: 10,
          artifact_version: 1,
          license: { redistributable: true },
        },
      ],
    });

    renderSettingsPage();

    const localCheckbox = await screen.findByRole("checkbox", {
      name: /local collins dictionary source/i,
    });
    vi.useFakeTimers();

    act(() => {
      fireEvent.click(localCheckbox);
    });
    const updatedLocalCheckbox = screen.getByRole("checkbox", {
      name: /local collins dictionary source/i,
    });

    expect(updatedLocalCheckbox).toHaveAttribute("aria-checked", "true");
    expect(
      screen.queryByText("Auto-saving shortly..."),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("Dictionary source changes pending."),
    ).not.toBeInTheDocument();
    expect(settingsMocks.updateSetting).not.toHaveBeenCalledWith(
      "enabledDictionarySourceIds",
      ["free_ecdict", "local_collins"],
    );

    act(() => {
      vi.advanceTimersByTime(800);
    });

    expect(settingsMocks.updateSetting).toHaveBeenCalledWith(
      "enabledDictionarySourceIds",
      ["free_ecdict", "local_collins"],
    );

    vi.useRealTimers();
  });

  it("coalesces rapid dictionary checkbox enable changes before saving", async () => {
    settingsMocks.dictionaryListSources.mockResolvedValue({
      items: [
        {
          source_id: "local_collins",
          display_name: "Local Collins",
          kind: "local",
          format: "legacy-sqlite-structured",
          capabilities: ["entry"],
          status: "ready",
          entry_count: 10,
          artifact_version: 1,
          license: { redistributable: false },
        },
        {
          source_id: "local_ldoce",
          display_name: "Local LDOCE",
          kind: "local",
          format: "legacy-sqlite-structured",
          capabilities: ["entry"],
          status: "ready",
          entry_count: 10,
          artifact_version: 1,
          license: { redistributable: false },
        },
        {
          source_id: "free_ecdict",
          display_name: "Free ECDICT",
          kind: "free",
          format: "ecdict",
          capabilities: ["entry"],
          status: "ready",
          entry_count: 10,
          artifact_version: 1,
          license: { redistributable: true },
        },
      ],
    });

    renderSettingsPage();

    const localCheckbox = await screen.findByRole("checkbox", {
      name: /local collins dictionary source/i,
    });
    vi.useFakeTimers();

    act(() => {
      fireEvent.click(localCheckbox);
    });
    const updatedLdoceCheckbox = screen.getByRole("checkbox", {
      name: /local ldoce dictionary source/i,
    });
    act(() => {
      fireEvent.click(updatedLdoceCheckbox);
    });
    const updatedLocalCheckbox = screen.getByRole("checkbox", {
      name: /local collins dictionary source/i,
    });
    const twiceUpdatedLdoceCheckbox = screen.getByRole("checkbox", {
      name: /local ldoce dictionary source/i,
    });

    expect(updatedLocalCheckbox).toHaveAttribute("aria-checked", "true");
    expect(twiceUpdatedLdoceCheckbox).toHaveAttribute("aria-checked", "true");
    expect(settingsMocks.updateSetting).not.toHaveBeenCalledWith(
      "enabledDictionarySourceIds",
      expect.anything(),
    );

    act(() => {
      vi.advanceTimersByTime(800);
    });

    const dictionarySaveCalls = settingsMocks.updateSetting.mock.calls.filter(
      ([key]) => key === "enabledDictionarySourceIds",
    );
    expect(dictionarySaveCalls).toEqual([
      [
        "enabledDictionarySourceIds",
        ["free_ecdict", "local_collins", "local_ldoce"],
      ],
    ]);

    vi.useRealTimers();
  });

  it("saves dictionary sources in the order selected with move controls", async () => {
    settingsMocks.globalSettings.enabledDictionarySourceIds = [
      "free_ecdict",
      "local_collins",
      "local_ldoce",
    ];
    settingsMocks.dictionaryListSources.mockResolvedValue({
      items: [
        {
          source_id: "local_collins",
          display_name: "Local Collins",
          kind: "local",
          format: "legacy-sqlite-structured",
          capabilities: ["entry"],
          status: "ready",
          entry_count: 10,
          artifact_version: 1,
          license: { redistributable: false },
        },
        {
          source_id: "local_ldoce",
          display_name: "Local LDOCE",
          kind: "local",
          format: "legacy-sqlite-structured",
          capabilities: ["entry"],
          status: "ready",
          entry_count: 10,
          artifact_version: 1,
          license: { redistributable: false },
        },
        {
          source_id: "free_ecdict",
          display_name: "Free ECDICT",
          kind: "free",
          format: "ecdict",
          capabilities: ["entry"],
          status: "ready",
          entry_count: 10,
          artifact_version: 1,
          license: { redistributable: true },
        },
      ],
    });

    renderSettingsPage();
    await screen.findByRole("checkbox", {
      name: /local collins dictionary source/i,
    });
    vi.useFakeTimers();

    fireEvent.click(
      screen.getByRole("button", { name: /move local collins up/i }),
    );

    act(() => {
      vi.advanceTimersByTime(800);
    });

    expect(settingsMocks.updateSetting).toHaveBeenCalledWith(
      "enabledDictionarySourceIds",
      ["local_collins", "free_ecdict", "local_ldoce"],
    );

    vi.useRealTimers();
  });

  it("reactivates a dictionary at its previous custom position", async () => {
    settingsMocks.globalSettings.enabledDictionarySourceIds = [
      "free_ecdict",
      "local_collins",
      "local_ldoce",
    ];
    settingsMocks.dictionaryListSources.mockResolvedValue({
      items: [
        {
          source_id: "local_collins",
          display_name: "Local Collins",
          kind: "local",
          format: "legacy-sqlite-structured",
          capabilities: ["entry"],
          status: "ready",
          entry_count: 10,
          artifact_version: 1,
          license: { redistributable: false },
        },
        {
          source_id: "local_ldoce",
          display_name: "Local LDOCE",
          kind: "local",
          format: "legacy-sqlite-structured",
          capabilities: ["entry"],
          status: "ready",
          entry_count: 10,
          artifact_version: 1,
          license: { redistributable: false },
        },
        {
          source_id: "free_ecdict",
          display_name: "Free ECDICT",
          kind: "free",
          format: "ecdict",
          capabilities: ["entry"],
          status: "ready",
          entry_count: 10,
          artifact_version: 1,
          license: { redistributable: true },
        },
      ],
    });

    renderSettingsPage();
    await screen.findByRole("checkbox", {
      name: /local collins dictionary source/i,
    });
    vi.useFakeTimers();

    fireEvent.click(
      screen.getByRole("button", { name: /move local collins up/i }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: /local collins dictionary source/i,
      }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: /local collins dictionary source/i,
      }),
    );

    act(() => {
      vi.advanceTimersByTime(800);
    });

    expect(settingsMocks.updateSetting).toHaveBeenLastCalledWith(
      "enabledDictionarySourceIds",
      ["local_collins", "free_ecdict", "local_ldoce"],
    );

    vi.useRealTimers();
  });

  it("scans and starts a local dictionary build job", async () => {
    const user = userEvent.setup();
    settingsMocks.getDesktopRuntimeInfo.mockResolvedValue({
      platform: "win32",
      appVersion: "0.0.0-test",
      backendMode: "sidecar",
      backendBaseUrl: "http://127.0.0.1:8000",
      backendIsLocal: true,
      dictionaryMode: "sidecar",
      dictionaryBaseUrl: "http://127.0.0.1:8011",
      dictionaryIsLocal: true,
      appUrl: "http://127.0.0.1:5173",
      logPath: "C:\\Logs\\lumoralingo.log",
    });
    settingsMocks.dictionaryGetLocalImportCapabilities.mockResolvedValue(
      createDictionaryImportCapabilities({
        enabled: true,
        available: true,
        profile: "default",
        reason_code: "available",
        message: "Server-side dictionary import is available.",
        allowed_roots_configured: true,
        allowed_roots: ["C:\\content\\eudict"],
        root_statuses: [
          {
            root: "C:\\content\\eudict",
            exists: true,
            is_dir: true,
          },
        ],
        can_scan_server_paths: true,
        can_build_runtime_artifacts: true,
        artifact_dir: "C:\\Artifacts",
        output_root: "C:\\Artifacts\\imports",
        work_dir: "C:\\Artifacts\\jobs",
        output_root_writable: true,
        work_dir_writable: true,
        max_concurrent_jobs: 1,
      }),
    );
    settingsMocks.dictionaryPlanLocalImport.mockResolvedValue({
      summary: { source_count: 1, total_size_bytes: 4096 },
      validation: { issue_count: 0, issues: [] },
      sources: [
        {
          source_id: "local_fixture",
          display_name: "Fixture Dictionary",
          total_size_bytes: 4096,
          mdd_paths: [],
          warnings: ["no_mdd_resources"],
        },
      ],
    });
    settingsMocks.dictionaryStartLocalImportJob.mockResolvedValue({
      job_id: "job1",
      status: "queued",
      created_at: "2026-01-01T00:00:00+00:00",
      request: {},
      progress: {
        entry_count: 0,
        resource_count: 0,
        import_error_count: 0,
        elapsed_seconds: 0,
        entries_per_second: 0,
      },
      roots: [],
    });

    renderSettingsPage();

    await user.type(
      await screen.findByPlaceholderText(/optional local dictionary folder/i),
      "C:\\content\\eudict",
    );
    await user.click(screen.getByRole("button", { name: /^scan$/i }));
    await screen.findByText("Fixture Dictionary");
    await user.click(screen.getByRole("button", { name: /build selected/i }));

    await waitFor(() => {
      expect(settingsMocks.dictionaryPlanLocalImport).toHaveBeenCalledWith({
        roots: ["C:\\content\\eudict"],
      });
      expect(settingsMocks.dictionaryStartLocalImportJob).toHaveBeenCalledWith(
        expect.objectContaining({
          roots: ["C:\\content\\eudict"],
          source_ids: ["local_fixture"],
          resource_policy: "mdd-under-limit",
        }),
      );
    });
  });

  it("hides dictionary import controls when capability is unavailable", async () => {
    renderSettingsPage();

    expect(
      await screen.findByText(/local dictionary import is disabled/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^scan$/i })).toBeNull();
    expect(settingsMocks.dictionaryListLocalImportJobs).not.toHaveBeenCalled();
  });
});
