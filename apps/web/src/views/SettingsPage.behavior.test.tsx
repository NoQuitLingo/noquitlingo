import {
  act,
  fireEvent,
  render as renderDOM,
  renderHook,
  cleanup,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode, type ReactElement } from "react";
import {
  aiConsentApi,
  authService,
  userSettingsApi,
  type AiConsentChoice,
} from "@noquitlingo/api";
import {
  bindClientPolicyAdmission,
  refreshClientCapabilities,
  usePodcastAudioRelayAllowed,
} from "@noquitlingo/shared/client-policy";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
  dictionarySourcesResource,
} from "@noquitlingo/shared/client-cache";
import {
  registerVocabulary,
  snapshotLocalResource,
  type PreparationRecipe,
} from "@noquitlingo/shared/local-data";
import {
  createWebLocalFixture,
  businessJson,
  type WebLocalFixture,
} from "../test/localDataFixture";
let business: WebLocalFixture;
let cache: ClientReadCache;
let unbindCapabilities: () => void;
let removeVocabulary: () => void;
let entryRecipe: PreparationRecipe | undefined;
const summaries = new Map<number, Record<string, unknown>>();
function localDictionarySource(
  source_id: string,
  display_name: string,
  entry_count: number,
) {
  return {
    source_id,
    display_name,
    kind: "local",
    format: "mdict",
    artifact_version: 1,
    status: "ready",
    capabilities: ["entry"],
    entry_count,
  };
}
function render(ui: ReactElement) {
  return renderDOM(ui, { wrapper: business.wrapper });
}
async function prepareEntries() {
  while (await entryRecipe?.run(await business.runtime.context())) {
    /* actual bounded acquisition */
  }
}
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UiLocalePreference } from "@noquitlingo/i18n";
import type {
  DeviceSource,
  LocalDictionaryRequest,
  LocalDictionaryResponse,
} from "@noquitlingo/shared/local-dictionaries";
import {
  setDictionarySourceSelectionEnabled,
  type ExplanationLocale,
} from "@noquitlingo/shared";

import { version as webVersion } from "../../package.json";
import { useAiFeaturePermission } from "../hooks/useAiPermissions";
import { webConsent } from "../hooks/webAiConsent";
import SettingsPage from "./SettingsPage";
import AboutSettingsPage from "./settings/AboutSettingsPage";
import OpenSourceLicensesPage from "./settings/OpenSourceLicensesPage";
import WhatsNewSettingsPage from "./settings/WhatsNewSettingsPage";
import { authFetch } from "../api/auth";
import { ToastProvider } from "../components/ui/Toast";
import { reorderDictionarySourceSelection } from "./dictionarySourceSelection";
import { shouldShowStorybookOpener } from "./settingsStorybookOpener";

vi.mock("@noquitlingo/shared/client-policy", async (load) => ({
  ...(await load<typeof import("@noquitlingo/shared/client-policy")>()),
  useBetaOptInAvailable: () => false,
  usePodcastAudioRelayAllowed: vi.fn(),
}));

const settingsMocks = vi.hoisted(() => ({
  globalSettings: {
    theme: "system" as "system" | "light" | "dark",
    uiLocalePreference: "system" as UiLocalePreference,
    explanationLocale: "en-US" as ExplanationLocale,
    autoPronounce: true,
    lookupPronunciationSource: "client" as "client" | "server",
    lookupPronunciationServerProvider: "default",
    readingWordWiseEnabled: false,
    readingWordWiseIncludeUnhighlightedCollocations: false,
    markerModePrefetchExplanation: false,
    collocationDisplayLevel: "core" as "basic" | "core" | "full",
    podcastSpeed: 1,
    podcastProxyPlaybackEnabled: false,
    podcastKeymapMode: "standard",
    focusListeningQuickMarkEnabled: false,
    unclearMarkAutoReplayCount: 0,
    unclearMarkRevealContextOnFinalReplay: false,
    focusListeningTranscriptRevealOnDemand: false,
    backendOverrideEnabled: false,
    backendBaseUrl: "",
    transcriptionRemoteUrl: "",
    enabledDictionarySourceIds: undefined as string[] | undefined,
    contextualLookupMaxTurns: 10,
    desktopContentDownloadDir: "",
  },
  updateSetting: vi.fn(),
  getWordbooks: vi.fn(),
  listWordbookRecords: vi.fn(),
  getActiveWordbookEntries: vi.fn(),
  deleteWordbook: vi.fn(),
  importWordbook: vi.fn(),
  setWordbookActive: vi.fn(),
  activeAccountBackend: "http://127.0.0.1:8000",
  getAuthBaseUrl: vi.fn(),
  getDesktopRuntimeInfo: vi.fn(),
  getDesktopSystemPath: vi.fn(),
  pickDesktopDirectory: vi.fn(),
  openDesktopLogDirectory: vi.fn(),
  exportDesktopDiagnosticsBundle: vi.fn(),
  saveBlobWithDesktopDialog: vi.fn(),
  getDesktopLocalBackupPayloadFromApi: vi.fn(),
  getDesktopLocalRuntimeFromApi: vi.fn(),
  loadDesktopSettingsSnapshot: vi.fn(),
  patchDesktopSettingsSnapshot: vi.fn(),
  dictionaryListSources: vi.fn(),
  dictionaryGetLocalImportCapabilities: vi.fn(),
  dictionaryPlanLocalImport: vi.fn(),
  dictionaryStartLocalImportJob: vi.fn(),
  dictionaryListLocalImportJobs: vi.fn(),
  dictionaryCancelLocalImportJob: vi.fn(),
  dictionaryRetryLocalImportJob: vi.fn(),
  revalidateUserProfile: vi.fn(),
  capabilities: vi.fn(),
}));

// Cache lifecycle/clearing has real-owner coverage in the dedicated panel tests.
// Keep these Settings layout/preferences cases independent of disk and IPC.
vi.mock("./settings/ClientCacheSettingsPanel", () => ({
  ClientCacheSettingsPanel: () => <section aria-label="Local cache" />,
}));

vi.mock("../components/layout/AppTopNav", () => ({
  default: () => <nav aria-label="App navigation" />,
}));

vi.mock("../components/layout/AccountMenu", () => ({
  AccountMenu: () => (
    <div>
      <div>Account Actions</div>
      <div>Accounts</div>
      <button type="button">Change Password</button>
      <button type="button">Add Account</button>
      <button type="button">Log out</button>
      <div>Account manager</div>
    </div>
  ),
}));

vi.mock("../context/AuthContext", () => ({
  useAuth: () => ({
    user: { username: "Ada", email: "ada@example.com" },
    revalidateUserProfile: settingsMocks.revalidateUserProfile,
  }),
}));

vi.mock("../auth/accountProfiles", () => ({
  getActiveAccountBackendOrigin: () => settingsMocks.activeAccountBackend,
  readAccountRegistry: () => ({
    activeAccountId: "account-1",
    accounts: [
      {
        id: "account-1",
        email: "ada@example.com",
        backendBaseUrl: settingsMocks.activeAccountBackend,
      },
    ],
    tokensByAccountId: {},
  }),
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

vi.mock("../api/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/auth")>()),
  getAuthBaseUrl: settingsMocks.getAuthBaseUrl,
  authFetch: (...args: Parameters<typeof authService.authFetch>) =>
    authService.authFetch(...args),
}));

vi.mock("../lib/webClientCache", () => ({
  getWebClientCache: () => cache,
  getWebClientReadQueryClient: () => business.client,
}));

vi.mock("../api/userSettings", () => ({
  deleteWordbook: settingsMocks.deleteWordbook,
  getActiveWordbookEntries: settingsMocks.getActiveWordbookEntries,
  getWordbooks: settingsMocks.listWordbookRecords,
  importWordbook: settingsMocks.importWordbook,
  setWordbookActive: settingsMocks.setWordbookActive,
}));

vi.mock("../utils/desktopBridge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/desktopBridge")>()),
  exportDesktopDiagnosticsBundle: settingsMocks.exportDesktopDiagnosticsBundle,
  getDesktopRuntimeInfo: settingsMocks.getDesktopRuntimeInfo,
  getDesktopSystemPath: settingsMocks.getDesktopSystemPath,
  loadDesktopSettingsSnapshot: settingsMocks.loadDesktopSettingsSnapshot,
  pickDesktopDirectory: settingsMocks.pickDesktopDirectory,
  openDesktopLogDirectory: settingsMocks.openDesktopLogDirectory,
  saveBlobWithDesktopDialog: settingsMocks.saveBlobWithDesktopDialog,
  patchDesktopSettingsSnapshot: settingsMocks.patchDesktopSettingsSnapshot,
}));

vi.mock("../api/desktopLocalBackup", () => ({
  getDesktopLocalBackupPayloadFromApi:
    settingsMocks.getDesktopLocalBackupPayloadFromApi,
  getDesktopLocalRuntimeFromApi: settingsMocks.getDesktopLocalRuntimeFromApi,
}));

vi.mock("../api/dictionary", () => ({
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
    <ToastProvider>
      <MemoryRouter initialEntries={["/settings"]}>
        <Routes>
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/settings/about" element={<AboutSettingsPage />} />
          <Route
            path="/settings/whats-new"
            element={<WhatsNewSettingsPage />}
          />
          <Route
            path="/settings/open-source-licenses"
            element={<OpenSourceLicensesPage />}
          />
        </Routes>
      </MemoryRouter>
    </ToastProvider>,
  );
}

function mockFeedbackCapability(enabled: boolean) {
  return settingsMocks.capabilities.mockResolvedValue({
    feedback: enabled
      ? {
          state: "available",
          max_message_chars: 5_000,
          max_screenshots: 3,
          max_screenshot_bytes: 5 * 1024 * 1024,
          retention_days: 30,
        }
      : null,
  });
}

function setSettingsViewport(isMobile: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: isMobile && query.includes("max-width"),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function mockDesktopSettingsScroll(container: HTMLElement) {
  const scroll = container.querySelector<HTMLElement>(".overscroll-y-contain")!;
  const positions = [0, 140, 220, 300, 450, 770, 960, 1400, 1700, 1950];
  const sections = container.querySelectorAll<HTMLElement>(
    "[data-settings-section]",
  );
  expect(sections).toHaveLength(positions.length);
  const viewportTop = 80;
  const viewportHeight = 600;
  const contentHeight = 2450;
  Object.defineProperties(scroll, {
    clientHeight: { configurable: true, value: viewportHeight },
    scrollHeight: { configurable: true, value: contentHeight },
  });
  vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue({
    top: viewportTop,
  } as DOMRect);
  sections.forEach((section, index) => {
    vi.spyOn(section, "getBoundingClientRect").mockImplementation(
      () =>
        ({ top: viewportTop + positions[index] - scroll.scrollTop }) as DOMRect,
    );
  });
  const scrollTo = vi.fn(({ top }: ScrollToOptions) => {
    scroll.scrollTop = Math.max(
      0,
      Math.min(top ?? 0, contentHeight - viewportHeight),
    );
    fireEvent.scroll(scroll);
  });
  Object.defineProperty(scroll, "scrollTo", {
    configurable: true,
    value: scrollTo,
  });
  return { scroll, scrollTo };
}

function sectionNamed(name: string) {
  const heading = screen.getByRole("heading", { name });
  const section = heading.closest("section");
  if (!section) {
    throw new Error(`Missing section for ${name}`);
  }
  return within(section);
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

function createLocalBackupPayload(overrides: Record<string, unknown> = {}) {
  return {
    format: "noquitlingo.desktop-local-backup.v1",
    generatedAt: "2026-07-02T00:00:00.000Z",
    schemaVersion: 1,
    includesMediaBodies: false,
    mediaPolicy: {
      defaultExportExcludesMediaBodies: true,
      mediaArchiveIsSeparateExplicitAction: true,
    },
    localProfile: {
      localProfileId: "profile-1",
      deviceId: "device-1",
      displayName: "Offline User",
      cloudAccountId: null,
      bindingState: "local_only",
      createdAt: "2026-07-02T00:00:00.000Z",
      updatedAt: "2026-07-02T00:00:00.000Z",
    },
    mergePreview: {
      canMerge: { count: 3, bytes: 4096 },
      metadataOnly: { count: 1, bytes: 1024 },
      localOnly: { count: 2, bytes: 2048 },
      optionalUpload: { count: 0, bytes: 0 },
      pendingMutationCount: 2,
      conflictCount: 1,
    },
    excludedMedia: {
      resourceCount: 2,
      bytes: 2048,
      reason: "Media bodies are excluded.",
    },
    counts: { resources: 2, sync: 2 },
    data: {},
    ...overrides,
  };
}

describe("SettingsPage Storybook opener", () => {
  afterEach(() => {
    cleanup();
    unbindCapabilities();
    removeVocabulary();
    business.dispose();
    cache.dispose();
    vi.useRealTimers();
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.mocked(usePodcastAudioRelayAllowed).mockReturnValue(false);
    settingsMocks.globalSettings = {
      theme: "system",
      uiLocalePreference: "system",
      explanationLocale: "en-US",
      autoPronounce: true,
      lookupPronunciationSource: "client",
      lookupPronunciationServerProvider: "default",
      readingWordWiseEnabled: false,
      readingWordWiseIncludeUnhighlightedCollocations: false,
      markerModePrefetchExplanation: false,
      collocationDisplayLevel: "core",
      podcastSpeed: 1,
      podcastProxyPlaybackEnabled: false,
      podcastKeymapMode: "standard",
      focusListeningQuickMarkEnabled: false,
      unclearMarkAutoReplayCount: 0,
      unclearMarkRevealContextOnFinalReplay: false,
      focusListeningTranscriptRevealOnDemand: false,
      backendOverrideEnabled: false,
      backendBaseUrl: "",
      transcriptionRemoteUrl: "",
      enabledDictionarySourceIds: undefined,
      contextualLookupMaxTurns: 10,
      desktopContentDownloadDir: "",
    };
    settingsMocks.updateSetting.mockReset();
    settingsMocks.getWordbooks.mockReset();
    settingsMocks.listWordbookRecords
      .mockReset()
      .mockImplementation(() => userSettingsApi.getWordbooks());
    settingsMocks.getActiveWordbookEntries.mockReset();
    settingsMocks.deleteWordbook.mockReset();
    settingsMocks.importWordbook.mockReset();
    settingsMocks.setWordbookActive.mockReset();
    settingsMocks.getAuthBaseUrl.mockReset();
    settingsMocks.getDesktopRuntimeInfo.mockReset();
    settingsMocks.getDesktopSystemPath.mockReset();
    settingsMocks.pickDesktopDirectory.mockReset();
    settingsMocks.openDesktopLogDirectory.mockReset();
    settingsMocks.exportDesktopDiagnosticsBundle.mockReset();
    settingsMocks.saveBlobWithDesktopDialog.mockReset();
    settingsMocks.getDesktopLocalBackupPayloadFromApi.mockReset();
    settingsMocks.getDesktopLocalRuntimeFromApi.mockReset();
    settingsMocks.loadDesktopSettingsSnapshot.mockReset();
    settingsMocks.patchDesktopSettingsSnapshot.mockReset();
    settingsMocks.dictionaryListSources.mockReset();
    settingsMocks.dictionaryGetLocalImportCapabilities.mockReset();
    settingsMocks.dictionaryPlanLocalImport.mockReset();
    settingsMocks.dictionaryStartLocalImportJob.mockReset();
    settingsMocks.dictionaryListLocalImportJobs.mockReset();
    settingsMocks.dictionaryCancelLocalImportJob.mockReset();
    settingsMocks.dictionaryRetryLocalImportJob.mockReset();
    settingsMocks.revalidateUserProfile.mockReset();
    settingsMocks.capabilities.mockReset().mockResolvedValue({});

    settingsMocks.getWordbooks.mockResolvedValue({ items: [] });
    settingsMocks.getActiveWordbookEntries.mockResolvedValue({
      notModified: false,
      etag: null,
      snapshot: { words: [], phrases: [], total: 0 },
    });
    settingsMocks.activeAccountBackend = "http://127.0.0.1:8000";
    settingsMocks.getAuthBaseUrl.mockReturnValue(
      settingsMocks.activeAccountBackend,
    );
    settingsMocks.getDesktopRuntimeInfo.mockResolvedValue(null);
    settingsMocks.getDesktopSystemPath.mockResolvedValue("");
    settingsMocks.saveBlobWithDesktopDialog.mockResolvedValue(false);
    settingsMocks.getDesktopLocalBackupPayloadFromApi.mockResolvedValue(null);
    settingsMocks.getDesktopLocalRuntimeFromApi.mockRejectedValue(
      new Error("runtime unavailable"),
    );
    settingsMocks.loadDesktopSettingsSnapshot.mockResolvedValue(null);
    settingsMocks.patchDesktopSettingsSnapshot.mockImplementation(
      async (patch) => patch,
    );
    settingsMocks.dictionaryListSources.mockResolvedValue({ items: [] });
    settingsMocks.dictionaryGetLocalImportCapabilities.mockResolvedValue(
      createDictionaryImportCapabilities(),
    );
    settingsMocks.dictionaryListLocalImportJobs.mockResolvedValue([]);
    settingsMocks.revalidateUserProfile.mockResolvedValue(undefined);
    setSettingsViewport(false);
    cache = new ClientReadCache(createMemoryCacheStorage());
    const scope = createCacheScope("http://127.0.0.1:8000", "account-1");
    cache.setScope(scope);
    authService.setSessionScope(scope);
    unbindCapabilities = bindClientPolicyAdmission(cache);
    business = await createWebLocalFixture(cache);
    summaries.clear();
    entryRecipe = undefined;
    const register = business.runtime.registerRecipe.bind(business.runtime);
    vi.spyOn(business.runtime, "registerRecipe").mockImplementation(
      (recipe) => {
        if (recipe.id === "wordbooks:entries:en") entryRecipe = recipe;
        return register(recipe);
      },
    );
    vi.spyOn(authService, "authFetch").mockImplementation(
      async (path, options) => {
        const url = new URL(path, "http://127.0.0.1:8000");
        if (url.pathname === "/api/client-capabilities")
          return businessJson({
            schema_version: 1,
            backend_version: null,
            features: await settingsMocks.capabilities(),
          });
        if (url.pathname === "/api/dictionary/sources") {
          const response = await settingsMocks.dictionaryListSources();
          if (response instanceof Response) return response;
          return businessJson({
            ...response,
            runtime: {
              state: response.items.length ? "ready" : "unconfigured",
              source_count: response.items.length,
              queryable_source_count: response.items.filter(
                (item: { status: string }) => item.status === "ready",
              ).length,
              ...response.runtime,
            },
          });
        }
        const learning_language = url.searchParams.get("learning_language");
        if (url.pathname === "/api/settings/wordbooks") {
          const response = await settingsMocks.getWordbooks();
          const items = response.items.map((item: Record<string, unknown>) => ({
            learning_language,
            lifetime_id: `11111111-1111-4111-8111-${String(item.id).padStart(12, "0")}`,
            phrase_count: 0,
            entry_count: item.word_count ?? 0,
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
            ...item,
          }));
          for (const item of items) summaries.set(item.id, item);
          return businessJson({ learning_language, items });
        }
        const book = url.pathname.match(
          /^\/api\/settings\/wordbooks\/(\d+)\/entries$/,
        );
        if (book)
          return businessJson({
            learning_language,
            book_id: Number(book[1]),
            book_lifetime_id: url.searchParams.get("book_lifetime_id"),
            revision: "fixture-entries-v1",
            words: [],
            phrases: [],
            next_offset: null,
          });
        if (url.pathname === "/api/settings/wordbooks/local-command") {
          const input = JSON.parse(String(options?.body));
          return businessJson({
            learning_language: input.learning_language,
            operation_id: input.operation_id,
            book_id: input.book_id,
            book_lifetime_id: input.book_lifetime_id,
            deleted: input.action === "delete",
            item:
              input.action === "delete"
                ? null
                : {
                    ...summaries.get(input.book_id),
                    is_active: input.is_active,
                  },
          });
        }
        if (url.pathname === "/api/learning/highlight-state")
          return businessJson({
            schema_version: 3,
            learning_language,
            revision: `v3:sha256:${"0".repeat(64)}`,
            generated_at: "2026-01-01T00:00:00Z",
            wordbook: { words: [], phrases: [] },
            unfamiliar: { words: [], phrases: [] },
            mastered: { words: [], phrases: [] },
          });
        throw new Error(`Unexpected settings fixture route: ${url.pathname}`);
      },
    );
    removeVocabulary = registerVocabulary(business.runtime);
    settingsMocks.deleteWordbook.mockImplementation(async (id, lifetime) => {
      await prepareEntries();
      return userSettingsApi.deleteWordbook(id, lifetime);
    });
    settingsMocks.setWordbookActive.mockImplementation(
      async (id, lifetime, active) => {
        await prepareEntries();
        return userSettingsApi.setWordbookActive(id, lifetime, active);
      },
    );
    settingsMocks.getActiveWordbookEntries.mockImplementation(() =>
      userSettingsApi.getActiveWordbookEntries(),
    );
  });

  it("requests user profile revalidation when Settings mounts", async () => {
    render(
      <StrictMode>
        <MemoryRouter>
          <SettingsPage />
        </MemoryRouter>
      </StrictMode>,
    );

    await waitFor(() => {
      expect(settingsMocks.revalidateUserProfile).toHaveBeenCalledTimes(1);
    });
  });

  it("shows account management inside settings for mobile web", async () => {
    const user = userEvent.setup();
    setSettingsViewport(true);

    renderSettingsPage();

    expect(
      await screen.findByRole("button", { name: /Account/i }),
    ).toBeInTheDocument();
    expect(screen.getByText("Ada")).toBeInTheDocument();
    expect(screen.getByText("127.0.0.1")).toBeInTheDocument();
    expect(screen.queryByText("Account manager")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Account/i }));

    expect(await screen.findByText("Account manager")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Back/i })).toBeInTheDocument();
  });

  it("groups settings by the shared settings information architecture", async () => {
    renderSettingsPage();

    expect(
      await screen.findByRole("heading", { name: "App & UI" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Learning" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Content & Playback" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "System" })).toBeInTheDocument();
    expect(screen.queryByText("General Preferences")).not.toBeInTheDocument();
    expect(screen.queryByText("Podcast Defaults")).not.toBeInTheDocument();
  });

  it("places key settings under the shared groups", async () => {
    vi.mocked(usePodcastAudioRelayAllowed).mockReturnValue(true);
    renderSettingsPage();

    expect(
      await screen.findByRole("heading", { name: "App & UI" }),
    ).toBeInTheDocument();

    const appAndUi = sectionNamed("App & UI");
    expect(appAndUi.getByText("Appearance")).toBeInTheDocument();
    expect(
      appAndUi.getByRole("button", { name: "System" }),
    ).toBeInTheDocument();
    expect(
      appAndUi.getByText("Play pronunciation on lookup"),
    ).toBeInTheDocument();
    const learning = sectionNamed("Learning");
    expect(
      learning.getByText("Prepare AI explanations when marking"),
    ).toBeInTheDocument();
    expect(learning.getByText("Phrases to highlight")).toBeInTheDocument();
    expect(
      learning.getByRole("button", { name: "Medium + hard" }),
    ).toBeInTheDocument();
    expect(
      learning.getByText("Max follow-up questions per lookup"),
    ).toBeInTheDocument();
    expect(learning.getByText("10 questions")).toBeInTheDocument();
    expect(learning.getByText("Shared Wordbooks")).toBeInTheDocument();
    expect(
      learning.getByRole("heading", { name: "Dictionaries" }),
    ).toBeInTheDocument();
    expect(learning.queryByText("Active Dictionaries")).not.toBeInTheDocument();
    expect(
      learning.getByText("Auto-replay segments marked as unclear"),
    ).toBeInTheDocument();
    expect(
      learning.getByRole("button", { name: "Mark only, no replay" }),
    ).toBeInTheDocument();
    expect(learning.queryByText(/on the last play/)).not.toBeInTheDocument();
    expect(
      learning.queryByText("Focus Listening Quick Mark"),
    ).not.toBeInTheDocument();

    const contentPlayback = sectionNamed("Content & Playback");
    expect(contentPlayback.queryByText("Podcast transcription")).toBeNull();
    expect(
      contentPlayback.getByText("Default podcast speed"),
    ).toBeInTheDocument();
    expect(
      contentPlayback.getByText(
        "Play and download podcast audio through the server",
      ),
    ).toBeInTheDocument();
    expect(
      contentPlayback.queryByText("Focus Listening Quick Mark"),
    ).not.toBeInTheDocument();

    const system = sectionNamed("System");
    expect(system.getByText("Server Address")).toBeInTheDocument();
    expect(system.getByText("Design System")).toBeInTheDocument();
    expect(
      screen.queryByText("Realtime Caption Provider"),
    ).not.toBeInTheDocument();
  });

  it.each(["packaged", "dev"])(
    "offers native transcription in %s desktop without probing until selected",
    (build) => {
      const podcastTranscription = { models: vi.fn(), devices: vi.fn() };
      vi.stubGlobal("noQuitLingoDesktop", {
        connectedOnly: build === "packaged",
        podcastTranscription,
      });
      try {
        renderSettingsPage();
        const playback = sectionNamed("Content & Playback");
        expect(
          playback.getByRole("button", { name: "Cloud", pressed: true }),
        ).toBeInTheDocument();
        expect(
          playback.getByRole("button", { name: "On this device" }),
        ).toBeInTheDocument();
        const serviceUrl = playback.queryByLabelText(
          "Audio transcription service URL",
        );
        if (build === "dev") expect(serviceUrl).toBeInTheDocument();
        else expect(serviceUrl).toBeNull();
        expect(podcastTranscription.models).not.toHaveBeenCalled();
        expect(podcastTranscription.devices).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it("keeps the existing transcription settings in Desktop Local-Only mode", async () => {
    settingsMocks.getDesktopRuntimeInfo.mockResolvedValue({
      platform: "win32",
      desktopRuntimeMode: "local-only",
    });
    vi.stubGlobal("noQuitLingoDesktop", {
      podcastTranscription: { models: vi.fn(), devices: vi.fn() },
    });
    try {
      renderSettingsPage();
      const playback = sectionNamed("Content & Playback");
      expect(
        playback.getByLabelText("Audio transcription service URL"),
      ).toBeInTheDocument();
      await waitFor(() => {
        expect(
          playback.queryByRole("button", { name: "On this device" }),
        ).not.toBeInTheDocument();
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("clears Updated only for the approved permission and keeps Live CC on during alignment review", async () => {
    const user = userEvent.setup();
    const phrase: AiConsentChoice = {
      feature: "phrase",
      enabled: false,
      attention: "review",
      recipients: ["New recipient"],
      disclosure_version: "v2",
    };
    const library: AiConsentChoice = { ...phrase, feature: "library" };
    const subtitles: AiConsentChoice = {
      ...phrase,
      feature: "live_cc",
      enabled: true,
      alignment_enabled: false,
      alignment_recipients: ["Alignment recipient"],
      attention: "alignment_changed",
    };
    vi.spyOn(aiConsentApi, "read").mockResolvedValue({
      choices: [phrase, library, subtitles],
    });
    vi.spyOn(aiConsentApi, "update").mockResolvedValue({
      choices: [
        { ...phrase, enabled: true, attention: null },
        library,
        subtitles,
      ],
    });

    renderSettingsPage();
    const explain = await screen.findByRole("button", {
      name: "Explain a phrase",
    });
    expect(explain).toHaveAccessibleDescription("Updated");
    expect(explain).toHaveAttribute("aria-pressed", "false");
    await user.click(explain);
    await waitFor(() =>
      expect(explain).toHaveAttribute("aria-pressed", "true"),
    );
    expect(explain).not.toHaveAccessibleDescription("Updated");
    expect(
      screen.getByRole("button", { name: "Organize your library" }),
    ).toHaveAccessibleDescription("Updated");
    const live = screen.getByRole("button", { name: "Podcast subtitles" });
    expect(live).toHaveAccessibleDescription("Updated");
    expect(live).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("button", { name: "Allow subtitle alignment" }),
    ).toBeEnabled();
  });

  const approvedPhrase: AiConsentChoice = {
    feature: "phrase",
    enabled: true,
    recipients: ["Fixture"],
    disclosure_version: "v1",
  };

  it("blocks use immediately and sends Off even when browser storage is full", async () => {
    vi.spyOn(aiConsentApi, "read").mockResolvedValue({
      choices: [approvedPhrase],
    });
    const response = Promise.withResolvers<void>();
    const update = vi
      .spyOn(aiConsentApi, "update")
      .mockImplementation(async () => {
        await response.promise;
        return { choices: [{ ...approvedPhrase, enabled: false }] };
      });
    const stop = webConsent.bindAiConsentSync(cache, business.client);
    try {
      const { result } = renderHook(() => useAiFeaturePermission("phrase"));
      renderSettingsPage();
      await waitFor(() => expect(result.current.allowed).toBe(true));
      const toggle = await screen.findByRole("button", {
        name: "Explain a phrase",
      });
      vi.spyOn(localStorage, "setItem").mockImplementation(() => {
        throw new DOMException("Storage full", "QuotaExceededError");
      });
      fireEvent.click(toggle);
      expect(result.current.canUse()).toBe(false);
      await waitFor(() =>
        expect(update).toHaveBeenCalledWith(
          cache.getAdmission().scope,
          { feature: "phrase", enabled: false, disclosure_version: "v1" },
          expect.any(AbortSignal),
        ),
      );
      expect(toggle).toHaveAttribute("aria-pressed", "false");
      response.resolve();
      await waitFor(() => expect(toggle).toBeEnabled());
      expect(result.current.canUse()).toBe(false);
      expect(webConsent.readAiConsentIntents(cache.getScope()!)).toEqual([]);
    } finally {
      response.resolve();
      stop();
    }
  });

  it("does not trust a server grant if pending withdrawals cannot be read", async () => {
    vi.spyOn(aiConsentApi, "read").mockResolvedValue({
      choices: [approvedPhrase],
    });
    const { result, rerender } = renderHook(() =>
      useAiFeaturePermission("phrase"),
    );
    await waitFor(() => expect(result.current.allowed).toBe(true));
    vi.spyOn(localStorage, "getItem").mockImplementation(() => {
      throw new DOMException("Storage blocked", "SecurityError");
    });
    expect(result.current.canUse()).toBe(false);
    rerender();
    expect(result.current.allowed).toBe(false);
  });

  it("updates the synced theme preference", async () => {
    const user = userEvent.setup();
    renderSettingsPage();

    await user.click(await screen.findByRole("button", { name: "Dark" }));

    expect(settingsMocks.updateSetting).toHaveBeenCalledWith("theme", "dark");
  });

  it("navigates desktop settings and tracks the section under the scroll anchor", async () => {
    const user = userEvent.setup();
    const capability = mockFeedbackCapability(false);
    const { container } = renderSettingsPage();
    const nav = await screen.findByRole("navigation", { name: "Settings" });
    const { scroll, scrollTo } = mockDesktopSettingsScroll(container);

    await user.click(within(nav).getByRole("button", { name: "Dictionaries" }));
    expect(scrollTo).toHaveBeenCalledWith({ top: 936, behavior: "instant" });
    await waitFor(() =>
      expect(
        within(nav).getByRole("button", { name: "Dictionaries" }),
      ).toHaveAttribute("aria-current", "location"),
    );

    scroll.scrollTop = 780;
    fireEvent.scroll(scroll);
    await waitFor(() =>
      expect(
        within(nav).getByRole("button", { name: "Shared Wordbooks" }),
      ).toHaveAttribute("aria-current", "location"),
    );
    expect(
      within(nav).getByRole("button", { name: "Dictionaries" }),
    ).not.toHaveAttribute("aria-current");

    scroll.scrollTop = 1740;
    fireEvent.scroll(scroll);
    await waitFor(() =>
      expect(
        within(nav).getByRole("button", { name: "System" }),
      ).toHaveAttribute("aria-current", "location"),
    );
    expect(capability).not.toHaveBeenCalled();

    scroll.scrollTop = scroll.scrollHeight - scroll.clientHeight;
    fireEvent.scroll(scroll);
    await waitFor(() =>
      expect(
        within(nav).getByRole("button", { name: "About" }),
      ).toHaveAttribute("aria-current", "location"),
    );
    const aboutHeading = screen.getByRole("heading", { name: "About" });
    const deletion = screen.getByRole("button", {
      name: "Delete account",
    });
    expect(
      aboutHeading.compareDocumentPosition(deletion) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      deletion.compareDocumentPosition(screen.getByText("Terms of Use")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await waitFor(() => expect(capability).toHaveBeenCalled());
  });

  it("shows the exact account and irreversible loss before password confirmation", async () => {
    const user = userEvent.setup();
    const request = vi.spyOn(authService, "deleteAccount").mockResolvedValue({
      user_id: "fixture-user",
      request_id: "fixture-request",
      status: "pending",
    });
    renderSettingsPage();

    const open = await screen.findByRole("button", { name: "Delete account" });
    await user.click(open);
    const dialog = within(
      screen.getByRole("dialog", { name: "Delete this account?" }),
    );
    expect(
      dialog.getByText(
        /Account: ada@example\.com\s+Server: http:\/\/127\.0\.0\.1:8000/,
      ),
    ).toBeInTheDocument();
    expect(dialog.getByText(/learning data, unsynced changes/)).toBeVisible();
    const retention = dialog.getByText(/Shared content may remain/);
    expect(retention).not.toBeVisible();
    expect(
      dialog.getByRole("button", { name: "Delete account" }),
    ).toBeDisabled();

    await user.click(dialog.getByText("View deletion details"));
    expect(retention).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(
      screen.queryByRole("dialog", { name: "Delete this account?" }),
    ).not.toBeInTheDocument();
    expect(request).not.toHaveBeenCalled();

    await user.click(open);
    const reopened = within(
      screen.getByRole("dialog", { name: "Delete this account?" }),
    );
    expect(reopened.getByText(/Shared content may remain/)).not.toBeVisible();
    await user.type(
      reopened.getByLabelText("Current password"),
      "fixture-password",
    );
    await user.click(reopened.getByRole("button", { name: "Delete account" }));
    expect(request).toHaveBeenCalledExactlyOnceWith(
      "fixture-password",
      authService.getSessionScope(),
      expect.any(Function),
    );
  });

  it("keeps the category index on mobile without a desktop sidebar", () => {
    setSettingsViewport(true);
    renderSettingsPage();
    expect(
      screen.queryByRole("navigation", { name: "Settings" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Preferences/ }),
    ).toBeInTheDocument();
  });

  it.each([
    { layout: "narrow", isMobile: true },
    { layout: "wide", isMobile: false },
  ])(
    "opens the feedback dialog only from About in $layout Settings",
    async ({ isMobile }) => {
      setSettingsViewport(isMobile);
      const user = userEvent.setup();
      const capability = mockFeedbackCapability(true);
      const { container } = renderSettingsPage();
      if (!isMobile) mockDesktopSettingsScroll(container);

      expect(
        screen.queryByRole("button", { name: "Send feedback" }),
      ).not.toBeInTheDocument();
      expect(capability).not.toHaveBeenCalled();
      await user.click(
        screen.getByRole(isMobile ? "link" : "button", { name: "About" }),
      );

      const about = isMobile
        ? within(screen.getByRole("main"))
        : sectionNamed("About");
      expect(about.getByRole("heading", { name: "About" })).toBeInTheDocument();
      expect(about.getByText(`Version ${webVersion}`)).toBeInTheDocument();
      expect(about.queryByText("NoQuitLingo", { exact: true })).toBeNull();
      const feedbackButton = await about.findByRole("button", {
        name: "Send feedback",
      });
      await user.click(feedbackButton);
      const dialog = within(
        screen.getByRole("dialog", { name: "Send feedback" }),
      );
      const message = dialog.getByRole("textbox", { name: "Your feedback" });
      if (!isMobile) await user.type(message, "Desktop draft");
      await user.click(dialog.getByRole("button", { name: "Close dialog" }));
      expect(
        screen.queryByRole("dialog", { name: "Send feedback" }),
      ).not.toBeInTheDocument();

      if (isMobile) {
        await user.click(
          about.getByRole("button", { name: "Back to Settings" }),
        );
        expect(screen.getByRole("link", { name: "About" })).toBeInTheDocument();
        expect(
          screen.queryByRole("button", { name: "Send feedback" }),
        ).not.toBeInTheDocument();
      } else {
        const nav = within(
          screen.getByRole("navigation", { name: "Settings" }),
        );
        await user.click(nav.getByRole("button", { name: "System" }));
        await user.click(nav.getByRole("button", { name: "About" }));
        await user.click(feedbackButton);
        const reopened = within(
          screen.getByRole("dialog", { name: "Send feedback" }),
        );
        expect(reopened.getByLabelText("Your feedback")).toHaveValue(
          "Desktop draft",
        );
      }
    },
  );

  it("copies the Web version without changing the button or advertising unfinished pages", async () => {
    setSettingsViewport(true);
    const user = userEvent.setup();
    mockFeedbackCapability(false);
    renderSettingsPage();

    await user.click(screen.getByRole("link", { name: "About" }));
    const about = within(screen.getByRole("main"));
    expect(about.getByText(`Version ${webVersion}`)).toBeInTheDocument();
    const copyVersion = about.getByRole("button", { name: "Copy version" });
    await user.click(copyVersion);
    const notifications = within(
      screen.getByRole("region", { name: "Notifications" }),
    );
    expect(await notifications.findByRole("status")).toHaveTextContent(
      "Copied",
    );
    expect(copyVersion).toHaveTextContent("Copy version");
    expect(await navigator.clipboard.readText()).toBe(
      `NoQuitLingo (Web)\nVersion ${webVersion}`,
    );

    expect(about.queryByText("Help Center")).not.toBeInTheDocument();
    expect(about.getByRole("link", { name: "Terms of Use" })).toHaveAttribute(
      "href",
      "https://noquitlingo.com/terms",
    );
    expect(about.getByRole("link", { name: "Privacy Policy" })).toHaveAttribute(
      "href",
      "https://noquitlingo.com/privacy",
    );
  });

  it("opens only third-party license disclosures from Legal & credits without feedback", async () => {
    setSettingsViewport(true);
    const user = userEvent.setup();
    mockFeedbackCapability(false);
    renderSettingsPage();

    await user.click(screen.getByRole("link", { name: "About" }));
    const updates = within(
      screen.getByRole("region", { name: "Updates & support" }),
    );
    expect(updates.getByRole("link", { name: "What's New" })).toBeVisible();
    expect(
      screen.queryByRole("heading", { name: "Updates & support" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Legal & credits" }),
    ).not.toBeInTheDocument();
    const legal = within(
      screen.getByRole("region", { name: "Legal & credits" }),
    );
    await user.click(legal.getByRole("link", { name: "Open-source licenses" }));

    const licensesPage = within(screen.getByRole("main"));
    expect(licensesPage.queryByText("NoQuitLingo")).not.toBeInTheDocument();

    const notices = within(
      screen.getByRole("region", { name: "Selected third-party notices" }),
    );
    const license = notices.getByText(
      /copyright .*lucide icons and contributors/i,
      {
        selector: "pre",
      },
    );
    expect(license).not.toBeVisible();
    await user.click(notices.getByText("Lucide", { exact: true }));
    expect(license).toBeVisible();
    await user.click(notices.getByText("Lucide", { exact: true }));
    expect(license).not.toBeVisible();
  });

  it("opens bundled release notes from About even when feedback is unavailable", async () => {
    setSettingsViewport(true);
    const user = userEvent.setup();
    mockFeedbackCapability(false);
    renderSettingsPage();

    await user.click(screen.getByRole("link", { name: "About" }));
    const about = within(screen.getByRole("main"));
    await user.click(about.getByRole("link", { name: "What's New" }));

    const notes = within(screen.getByRole("main"));
    expect(
      notes.getByRole("heading", { name: "What's New", level: 1 }),
    ).toBeInTheDocument();
    const [release] = notes.getAllByRole("article");
    expect(
      within(release).getByRole("heading", { name: /^Version / }),
    ).toBeInTheDocument();
    expect(
      within(release).getAllByRole("listitem")[0],
    ).not.toBeEmptyDOMElement();
  });

  it("keeps long desktop language lists collapsed into dropdowns", async () => {
    renderSettingsPage();

    const appLanguageRow = screen
      .getByText("App language")
      .closest("[data-settings-row]");
    const explanationLanguageRow = screen
      .getByText("AI explanation language")
      .closest("[data-settings-row]");

    expect(appLanguageRow).not.toBeNull();
    expect(explanationLanguageRow).not.toBeNull();
    expect(
      within(appLanguageRow as HTMLElement).getAllByRole("button"),
    ).toHaveLength(1);
    expect(
      within(explanationLanguageRow as HTMLElement).getAllByRole("button"),
    ).toHaveLength(1);
    expect(
      within(appLanguageRow as HTMLElement).getByRole("button", {
        name: "Follow system",
      }),
    ).toHaveAttribute("aria-haspopup", "listbox");
    expect(
      within(explanationLanguageRow as HTMLElement).getByRole("button", {
        name: "English (United States)",
      }),
    ).toHaveAttribute("aria-haspopup", "listbox");
  });

  it("updates app and explanation languages independently", async () => {
    const user = userEvent.setup();
    renderSettingsPage();

    const appLanguageRow = screen
      .getByText("App language")
      .closest("[data-settings-row]");
    expect(appLanguageRow).not.toBeNull();
    await user.click(
      within(appLanguageRow as HTMLElement).getByRole("button", {
        name: "Follow system",
      }),
    );
    await user.click(await screen.findByRole("button", { name: "简体中文" }));
    expect(settingsMocks.updateSetting).toHaveBeenCalledWith(
      "uiLocalePreference",
      "zh-CN",
    );

    const explanationLanguageRow = screen
      .getByText("AI explanation language")
      .closest("[data-settings-row]");
    expect(explanationLanguageRow).not.toBeNull();
    await user.click(
      within(explanationLanguageRow as HTMLElement).getByRole("button", {
        name: "English (United States)",
      }),
    );
    await user.click(await screen.findByRole("button", { name: "简体中文" }));
    expect(settingsMocks.updateSetting).toHaveBeenCalledWith(
      "explanationLocale",
      "zh-CN",
    );
  });

  it("saves lookup source independently and shows server providers only for server mode", async () => {
    const user = userEvent.setup();
    renderSettingsPage();
    expect(screen.queryByText("Server speech provider")).toBeNull();
    await user.click(screen.getByRole("button", { name: "On the server" }));
    expect(settingsMocks.updateSetting).toHaveBeenCalledWith(
      "lookupPronunciationSource",
      "server",
    );
  });

  it("selects the actual server default and offers Kitten when available", async () => {
    settingsMocks.globalSettings.lookupPronunciationSource = "server";
    settingsMocks.capabilities.mockResolvedValueOnce({
      speech_synthesis: {
        state: "available",
        default_provider: "edge",
        providers: ["edge", "deepgram", "kitten"],
      },
    });
    const user = userEvent.setup();
    renderSettingsPage();
    await user.click(await screen.findByRole("button", { name: "Edge" }));
    expect(screen.queryByText("Server default")).toBeNull();
    expect(screen.queryByText("Configured worker")).toBeNull();
    expect(settingsMocks.updateSetting).not.toHaveBeenCalledWith(
      "lookupPronunciationServerProvider",
      expect.anything(),
    );
    expect(screen.getByRole("button", { name: "Deepgram" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Kitten" }));
    expect(settingsMocks.updateSetting).toHaveBeenCalledWith(
      "lookupPronunciationServerProvider",
      "kitten",
    );
  });

  it("requires a new explicit choice when a synced provider is unavailable", async () => {
    settingsMocks.globalSettings.lookupPronunciationSource = "server";
    settingsMocks.globalSettings.lookupPronunciationServerProvider = "worker";
    settingsMocks.capabilities.mockResolvedValue({
      speech_synthesis: {
        state: "available",
        default_provider: "edge",
        providers: ["edge"],
      },
    });
    const user = userEvent.setup();
    renderSettingsPage();
    expect(
      await screen.findByText(
        "The selected provider isn\'t available on this server. Choose an available provider.",
      ),
    ).toBeTruthy();
    expect(settingsMocks.updateSetting).not.toHaveBeenCalledWith(
      "lookupPronunciationServerProvider",
      expect.anything(),
    );
    await user.click(screen.getByRole("button", { name: "Choose a provider" }));
    await user.click(screen.getByRole("button", { name: "Edge" }));
    expect(settingsMocks.updateSetting).toHaveBeenCalledWith(
      "lookupPronunciationServerProvider",
      "edge",
    );
  });

  it("silently recovers provider discovery without inventing a provider choice", async () => {
    settingsMocks.globalSettings.lookupPronunciationSource = "server";
    settingsMocks.capabilities.mockRejectedValueOnce(
      new Error("private provider detail"),
    );
    renderSettingsPage();
    await waitFor(() => expect(settingsMocks.capabilities).toHaveBeenCalled());
    expect(screen.queryByText("private provider detail")).toBeNull();
    expect(screen.queryByText("Try again")).toBeNull();
    await act(async () => {
      await refreshClientCapabilities();
    });
    expect(
      await screen.findByText(
        "No speech providers are available on this server.",
      ),
    ).toBeTruthy();
    expect(settingsMocks.updateSetting).not.toHaveBeenCalledWith(
      "lookupPronunciationServerProvider",
      expect.anything(),
    );
  });

  it("updates the global collocation display level", async () => {
    const user = userEvent.setup();
    renderSettingsPage();

    await user.click(await screen.findByRole("button", { name: "Hard only" }));

    expect(settingsMocks.updateSetting).toHaveBeenCalledWith(
      "collocationDisplayLevel",
      "basic",
    );
  });

  it("updates the synced contextual lookup follow-up limit", async () => {
    const user = userEvent.setup();
    renderSettingsPage();

    await user.click(
      await screen.findByRole("button", { name: "10 questions" }),
    );
    await user.click(
      await screen.findByRole("button", { name: "4 questions" }),
    );

    expect(settingsMocks.updateSetting).toHaveBeenCalledWith(
      "contextualLookupMaxTurns",
      4,
    );
  });

  it("suggests setting up a server dictionary when no dictionary can be used", async () => {
    settingsMocks.dictionaryListSources.mockResolvedValue({
      items: [],
      runtime: { state: "unconfigured" },
    });

    renderSettingsPage();

    expect(
      await screen.findByText("No dictionary is available"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Set up a dictionary on the connected server."),
    ).toBeInTheDocument();
  });

  it("does not expose technical source errors in the unavailable state", async () => {
    settingsMocks.dictionaryListSources.mockRejectedValue(
      new Error("Network request failed"),
    );

    renderSettingsPage();

    expect(
      await screen.findByText("No dictionary is available"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Network request failed"),
    ).not.toBeInTheDocument();
  });

  it("restores dictionary controls after restart and failed refresh, but withdraws a denied catalog", async () => {
    settingsMocks.dictionaryListSources.mockResolvedValue({
      items: [
        {
          source_id: "free_dictionary",
          display_name: "Free Dictionary",
          kind: "free",
          format: "sqlite",
          capabilities: ["entry"],
          status: "ready",
          artifact_version: 1,
          license: { redistributable: true },
        },
      ],
    });
    const first = renderSettingsPage();
    expect(
      await screen.findByRole("checkbox", {
        name: "Free Dictionary dictionary source",
      }),
    ).toHaveAttribute("aria-checked", "true");
    first.unmount();
    const scope = cache.getScope()!;
    cache.dispose();
    cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope(scope);
    settingsMocks.dictionaryListSources.mockRejectedValue(
      new TypeError("offline"),
    );
    await business.reopen(cache, true);
    renderSettingsPage();
    expect(
      await screen.findByRole("checkbox", {
        name: "Free Dictionary dictionary source",
      }),
    ).toHaveAttribute("aria-checked", "true");
    const resource = snapshotLocalResource(
      "saved-results",
      dictionarySourcesResource(authFetch),
    );
    await waitFor(() =>
      expect(business.runtime.refreshState(resource.id)).toBe("failed"),
    );
    expect(screen.queryByText("No dictionary is available")).toBeNull();
    settingsMocks.dictionaryListSources.mockResolvedValue(
      new Response(null, { status: 403 }),
    );
    await act(async () => {
      await business.runtime.synchronize(resource, true).catch(() => undefined);
    });
    expect(
      await screen.findByText("No dictionary is available"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("checkbox", {
        name: "Free Dictionary dictionary source",
      }),
    ).toBeNull();
  });

  it("keeps desktop diagnostics in System and the installed version in About even with feedback disabled", async () => {
    const user = userEvent.setup();
    const capability = mockFeedbackCapability(false);
    settingsMocks.getDesktopRuntimeInfo.mockResolvedValue({
      platform: "win32",
      appVersion: "1.2.3",
      backendMode: "sidecar",
      backendBaseUrl: "http://127.0.0.1:8000",
      backendIsLocal: true,
      dictionaryMode: "sidecar",
      dictionaryBaseUrl: "http://127.0.0.1:8001",
      dictionaryIsLocal: true,
      appUrl: "http://127.0.0.1:5173",
      logPath: "C:/logs",
    });

    const originalBridge = window.noQuitLingoDesktop;
    const writeClipboardText = vi.fn().mockResolvedValue(true);
    window.noQuitLingoDesktop = {
      writeClipboardText,
    } as NonNullable<Window["noQuitLingoDesktop"]>;
    try {
      const { container } = renderSettingsPage();
      mockDesktopSettingsScroll(container);
      const system = sectionNamed("System");
      expect(await system.findByText("Operating System")).toBeInTheDocument();
      expect(system.queryByText("Version 1.2.3")).not.toBeInTheDocument();
      expect(
        screen.queryByRole("heading", { name: "Desktop Runtime" }),
      ).not.toBeInTheDocument();

      const navigation = within(
        screen.getByRole("navigation", { name: "Settings" }),
      );
      await user.click(navigation.getByRole("button", { name: "About" }));
      const about = sectionNamed("About");
      expect(await about.findByText("Version 1.2.3")).toBeInTheDocument();
      const copyVersion = about.getByRole("button", { name: "Copy version" });
      const notifications = within(
        screen.getByRole("region", { name: "Notifications" }),
      );
      await user.click(copyVersion);
      expect(await notifications.findByRole("status")).toHaveTextContent(
        "Copied",
      );
      expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith(
        "NoQuitLingo (Desktop)\nVersion 1.2.3",
      );
      writeClipboardText.mockRejectedValueOnce(
        new Error("Clipboard unavailable"),
      );
      await user.click(copyVersion);
      expect(await notifications.findByRole("alert")).toHaveTextContent(
        "Couldn't copy",
      );
      expect(copyVersion).toHaveTextContent("Copy version");
      expect(capability).toHaveBeenCalled();
      expect(
        about.queryByRole("button", { name: "Send feedback" }),
      ).not.toBeInTheDocument();
    } finally {
      window.noQuitLingoDesktop = originalBridge;
    }
  });

  it("confirms when local desktop logs open without implying an upload", async () => {
    const user = userEvent.setup();
    settingsMocks.getDesktopRuntimeInfo.mockResolvedValue({
      platform: "win32",
      appVersion: "1.2.3",
      backendMode: "sidecar",
      backendBaseUrl: "http://127.0.0.1:8000",
      backendIsLocal: true,
      dictionaryMode: "sidecar",
      dictionaryBaseUrl: "http://127.0.0.1:8001",
      dictionaryIsLocal: true,
      appUrl: "http://127.0.0.1:5173",
      logPath: "C:/private/desktop.log",
    });
    settingsMocks.openDesktopLogDirectory.mockResolvedValue(true);

    renderSettingsPage();

    await user.click(await screen.findByRole("button", { name: "Open" }));
    expect(await sectionNamed("System").findByRole("status")).toHaveTextContent(
      "Local logs opened. Nothing was uploaded.",
    );
    expect(screen.queryByText(/C:\/private/)).not.toBeInTheDocument();
  });

  it("offers diagnostics when the desktop log folder cannot open", async () => {
    const user = userEvent.setup();
    settingsMocks.getDesktopRuntimeInfo.mockResolvedValue({
      platform: "win32",
      appVersion: "1.2.3",
      backendMode: "sidecar",
      backendBaseUrl: "http://127.0.0.1:8000",
      backendIsLocal: true,
      dictionaryMode: "sidecar",
      dictionaryBaseUrl: "http://127.0.0.1:8001",
      dictionaryIsLocal: true,
      appUrl: "http://127.0.0.1:5173",
      logPath: "C:/private/desktop.log",
    });
    settingsMocks.openDesktopLogDirectory.mockResolvedValue(false);

    renderSettingsPage();

    await user.click(await screen.findByRole("button", { name: "Open" }));
    expect(await sectionNamed("System").findByRole("status")).toHaveTextContent(
      "The log folder couldn't be opened. Export diagnostics instead.",
    );
    expect(screen.queryByText(/C:\/private/)).not.toBeInTheDocument();
  });

  it("keeps desktop content paths private and does not persist a fallback", async () => {
    settingsMocks.getDesktopRuntimeInfo.mockResolvedValue({
      platform: "win32",
      appVersion: "1.2.3",
      desktopRuntimeMode: "local-only",
      backendMode: "external",
      backendBaseUrl: "http://127.0.0.1:8000",
      backendIsLocal: true,
      contentRoot: "C:\\from-electron\\content",
      dictionaryMode: "sidecar",
      dictionaryBaseUrl: "http://127.0.0.1:8001",
      dictionaryIsLocal: true,
      appUrl: "http://127.0.0.1:5173",
      logPath: "C:/logs",
    });
    settingsMocks.getDesktopSystemPath.mockResolvedValue(
      "C:\\Users\\Ada\\Downloads",
    );
    settingsMocks.getDesktopLocalRuntimeFromApi.mockResolvedValue({
      content_root: "C:\\tmp\\noquitlingo-local\\content",
    });

    renderSettingsPage();

    expect(
      await screen.findByText("Learning content download location"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/C:\\tmp\\noquitlingo-local/),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/C:\\from-electron/)).not.toBeInTheDocument();
    expect(screen.queryByText(/C:\\Users\\Ada/)).not.toBeInTheDocument();
    expect(settingsMocks.getDesktopLocalRuntimeFromApi).not.toHaveBeenCalled();
    expect(settingsMocks.getDesktopSystemPath).not.toHaveBeenCalled();
    expect(settingsMocks.updateSetting).not.toHaveBeenCalledWith(
      "desktopContentDownloadDir",
      "C:\\Users\\Ada\\Downloads",
    );
  });

  it("exports a Desktop Local-Only backup without media bodies", async () => {
    const user = userEvent.setup();
    settingsMocks.globalSettings.backendOverrideEnabled = true;
    settingsMocks.globalSettings.backendBaseUrl = "https://remote.example.com";
    settingsMocks.getDesktopRuntimeInfo.mockResolvedValue({
      platform: "win32",
      appVersion: "1.2.3",
      desktopRuntimeMode: "local-only",
      backendMode: "sidecar",
      backendBaseUrl: "http://127.0.0.1:8000",
      backendIsLocal: true,
      dictionaryMode: "sidecar",
      dictionaryBaseUrl: "http://127.0.0.1:8001",
      dictionaryIsLocal: true,
      appUrl: "http://127.0.0.1:5173",
      logPath: "C:/logs",
    });
    settingsMocks.getDesktopLocalBackupPayloadFromApi.mockResolvedValue(
      createLocalBackupPayload(),
    );
    settingsMocks.saveBlobWithDesktopDialog.mockResolvedValue(true);

    renderSettingsPage();

    expect(await screen.findByText("Local Backup")).toBeInTheDocument();
    expect(
      sectionNamed("System").getByText("http://127.0.0.1:8000"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Media files are not included in this JSON backup/i),
    ).toBeInTheDocument();
    expect(await screen.findByText("Pending changes")).toBeInTheDocument();
    expect(screen.getByText("Conflicts")).toBeInTheDocument();
    expect(screen.getByText(/2 files \/ 2 KB/i)).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: /Export Local Backup/i }),
    );

    await waitFor(() => {
      expect(settingsMocks.saveBlobWithDesktopDialog).toHaveBeenCalledTimes(1);
    });
    expect(
      await screen.findByText(
        /Local backup exported\. Media files were not included/i,
      ),
    ).toBeInTheDocument();
  });

  it("saves device-only service configuration under desktop settings", async () => {
    const user = userEvent.setup();
    settingsMocks.getDesktopRuntimeInfo.mockResolvedValue({
      platform: "win32",
      appVersion: "1.2.3",
      desktopRuntimeMode: "local-only",
      backendMode: "sidecar",
      backendBaseUrl: "http://127.0.0.1:8000",
      backendIsLocal: true,
      dictionaryMode: "sidecar",
      dictionaryBaseUrl: "http://127.0.0.1:8001",
      dictionaryIsLocal: true,
      appUrl: "http://127.0.0.1:5173",
      logPath: "C:/logs",
    });
    settingsMocks.loadDesktopSettingsSnapshot.mockResolvedValue({
      desktopRuntimeMode: "local-only",
      backendBaseUrl: "",
      cloudSyncEnabled: false,
      localMergeRequired: false,
      providerSettings: {},
    });

    renderSettingsPage();

    expect(
      await screen.findByText("AI and Voice Services"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/apply only to device-only Desktop mode/i),
    ).toHaveTextContent(/Passwords and access keys aren't stored here/i);
    expect(
      screen.getByText(/Connected services may receive selected content/i),
    ).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText("AI service mode"), "local");
    const endpointInput = screen.getByLabelText("AI service address");
    await user.type(endpointInput, "http://127.0.0.1:11434");
    fireEvent.blur(endpointInput);

    await waitFor(() => {
      expect(
        settingsMocks.patchDesktopSettingsSnapshot,
      ).toHaveBeenLastCalledWith({
        providerSettings: {
          ai: expect.objectContaining({
            mode: "local",
            endpointUrl: "http://127.0.0.1:11434",
            configured: true,
          }),
        },
      });
    });
    expect(
      await screen.findByText(
        "Local service settings saved. Restart NoQuitLingo Desktop to apply them.",
      ),
    ).toBeInTheDocument();
  });

  it("hides and does not save device-only services when the active API is remote", async () => {
    settingsMocks.getAuthBaseUrl.mockReturnValue("https://api.example.com");
    settingsMocks.getDesktopRuntimeInfo.mockResolvedValue({
      platform: "win32",
      appVersion: "1.2.3",
      desktopRuntimeMode: "local-only",
      backendMode: "sidecar",
      backendBaseUrl: "http://127.0.0.1:8000",
      backendIsLocal: true,
      dictionaryMode: "sidecar",
      dictionaryBaseUrl: "http://127.0.0.1:8001",
      dictionaryIsLocal: true,
      appUrl: "http://127.0.0.1:5173",
      logPath: "C:/logs",
    });
    settingsMocks.loadDesktopSettingsSnapshot.mockResolvedValue({
      desktopRuntimeMode: "local-only",
      backendBaseUrl: "",
      cloudSyncEnabled: false,
      localMergeRequired: false,
      providerSettings: {
        ai: {
          mode: "local",
          provider: "ollama",
          endpointUrl: "http://127.0.0.1:11434",
          configured: true,
        },
      },
    });

    renderSettingsPage();

    expect(await screen.findByText("Operating System")).toBeInTheDocument();
    expect(screen.queryByText("AI and Voice Services")).not.toBeInTheDocument();
    expect(settingsMocks.patchDesktopSettingsSnapshot).not.toHaveBeenCalled();
  });

  it("does not save or flash saving when unchanged provider inputs blur", async () => {
    const user = userEvent.setup();
    settingsMocks.getDesktopRuntimeInfo.mockResolvedValue({
      platform: "win32",
      appVersion: "1.2.3",
      desktopRuntimeMode: "local-only",
      backendMode: "sidecar",
      backendBaseUrl: "http://127.0.0.1:8000",
      backendIsLocal: true,
      dictionaryMode: "sidecar",
      dictionaryBaseUrl: "http://127.0.0.1:8001",
      dictionaryIsLocal: true,
      appUrl: "http://127.0.0.1:5173",
      logPath: "C:/logs",
    });
    settingsMocks.loadDesktopSettingsSnapshot.mockResolvedValue({
      desktopRuntimeMode: "local-only",
      backendBaseUrl: "",
      cloudSyncEnabled: false,
      localMergeRequired: false,
      providerSettings: {
        ai: {
          mode: "local",
          provider: "ollama",
          endpointUrl: "http://127.0.0.1:11434",
          configured: true,
        },
      },
    });
    settingsMocks.patchDesktopSettingsSnapshot.mockImplementation(
      () => new Promise(() => {}),
    );

    renderSettingsPage();

    expect(
      await screen.findByText("AI and Voice Services"),
    ).toBeInTheDocument();
    const providerInput = screen.getByLabelText("AI service name");
    const endpointInput = screen.getByLabelText("AI service address");
    expect(providerInput).toHaveValue("ollama");
    expect(endpointInput).toHaveValue("http://127.0.0.1:11434");

    await user.click(providerInput);
    await user.click(endpointInput);
    fireEvent.blur(endpointInput);

    expect(settingsMocks.patchDesktopSettingsSnapshot).not.toHaveBeenCalled();
    expect(
      screen.queryByText("Saving service settings…"),
    ).not.toBeInTheDocument();
  });

  it("saves a Desktop local dictionary runtime artifact directory", async () => {
    const user = userEvent.setup();
    settingsMocks.getDesktopRuntimeInfo.mockResolvedValue({
      platform: "win32",
      appVersion: "1.2.3",
      desktopRuntimeMode: "local-only",
      backendMode: "sidecar",
      backendBaseUrl: "http://127.0.0.1:8000",
      backendIsLocal: true,
      dictionaryMode: "sidecar",
      dictionaryBaseUrl: "http://127.0.0.1:8011",
      dictionaryIsLocal: true,
      appUrl: "http://127.0.0.1:5173",
      logPath: "C:/logs",
    });
    settingsMocks.loadDesktopSettingsSnapshot.mockResolvedValue({
      desktopRuntimeMode: "local-only",
      backendBaseUrl: "",
      cloudSyncEnabled: false,
      localMergeRequired: false,
      dictionaryArtifactDir: "C:\\Old\\Artifacts",
      providerSettings: {
        ai: {
          mode: "local",
          provider: "ollama",
          endpointUrl: "http://127.0.0.1:11434",
          configured: true,
        },
      },
    });
    settingsMocks.pickDesktopDirectory.mockResolvedValue("C:\\Dicts\\runtime");

    renderSettingsPage();

    const title = await screen.findByText("Dictionary Files Folder");
    const row = title.closest("[data-settings-row]");
    expect(row).not.toBeNull();
    const artifactPath = within(row as HTMLElement).getByText(
      "C:\\Old\\Artifacts",
    );
    expect(artifactPath).toBeInTheDocument();

    const chooseButton = within(row as HTMLElement).getByRole("button", {
      name: /choose/i,
    });

    await user.click(chooseButton);

    await waitFor(() => {
      expect(settingsMocks.patchDesktopSettingsSnapshot).toHaveBeenCalledWith({
        dictionaryArtifactDir: "C:\\Dicts\\runtime",
      });
    });
    expect(settingsMocks.pickDesktopDirectory).toHaveBeenCalledWith(
      "Choose processed dictionary folder",
    );
    expect(
      await screen.findByText(/Dictionary folder saved/i),
    ).toBeInTheDocument();
  });

  it("omits the Cloud host from the compact Desktop account label", async () => {
    setSettingsViewport(true);
    settingsMocks.activeAccountBackend = "https://api.noquitlingo.net";
    settingsMocks.getAuthBaseUrl.mockReturnValue(
      settingsMocks.activeAccountBackend,
    );
    vi.stubGlobal("noQuitLingoDesktop", {});
    try {
      renderSettingsPage();
      const account = await screen.findByRole("button", {
        name: "Account, Ada",
      });
      expect(account).not.toHaveTextContent("api.noquitlingo.net");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("uses a native-style category index on mobile web", async () => {
    const user = userEvent.setup();
    setSettingsViewport(true);

    renderSettingsPage();

    const account = await screen.findByRole("button", {
      name: "Account, Ada, 127.0.0.1",
    });
    expect(within(account).getByText("Ada")).toBeVisible();
    expect(within(account).queryByText("Account")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Preferences/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Learning & intensive listening/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Shared Wordbooks/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Dictionaries/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Podcast/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Server Connection/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Play pronunciation on lookup"),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Shared Wordbooks/i }));

    expect(screen.getByRole("button", { name: /Back/i })).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "Shared Wordbooks" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Preferences/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Active Dictionaries")).not.toBeInTheDocument();
  });

  it("shows the active server instead of the saved sign-in override on mobile web", async () => {
    const user = userEvent.setup();
    const activeServer = "https://active.example.com:8443";
    setSettingsViewport(true);
    settingsMocks.globalSettings.backendOverrideEnabled = true;
    settingsMocks.globalSettings.backendBaseUrl =
      "https://previous.example.com";
    settingsMocks.getAuthBaseUrl.mockReturnValue(activeServer);

    renderSettingsPage();
    const connection = await screen.findByRole("button", {
      name: /Server Connection/,
    });
    expect(connection).toHaveTextContent(activeServer);
    await user.click(connection);

    const server = sectionNamed("Server Connection");
    expect(server.getByText("Server Address")).toBeInTheDocument();
    expect(server.getByText(activeServer)).toBeInTheDocument();
    expect(server.queryByRole("textbox")).not.toBeInTheDocument();
    expect(server.queryByText("Use a Custom Server")).not.toBeInTheDocument();
  });

  it.each(["cloud", "local-only"] as const)(
    "counts distinct ready linked dictionaries on the compact %s index",
    async (mode) => {
      setSettingsViewport(true);
      settingsMocks.getDesktopRuntimeInfo.mockResolvedValue({
        desktopRuntimeMode: mode,
      });
      settingsMocks.globalSettings.enabledDictionarySourceIds = ["oxford"];
      const backend = Promise.withResolvers<{
        items: ReturnType<typeof localDictionarySource>[];
      }>();
      settingsMocks.dictionaryListSources.mockReturnValue(backend.promise);
      const linked = Promise.withResolvers<LocalDictionaryResponse>();
      const request = vi.fn(() => linked.promise);
      const bridge = window.noQuitLingoDesktop;
      window.noQuitLingoDesktop = {
        ...bridge,
        localDictionaries: {
          available: true,
          request,
          subscribe: () => () => undefined,
        },
      } as NonNullable<Window["noQuitLingoDesktop"]>;
      try {
        renderSettingsPage();
        const row = screen.getByRole("button", { name: "Dictionaries" });
        await waitFor(() =>
          expect(request).toHaveBeenCalledWith({ operation: "catalog" }),
        );
        const ready: DeviceSource = {
          installationId: "installation-a",
          folderId: "folder",
          title: "Linked",
          enabled: true,
          order: 0,
          revision: "revision",
          status: "ready",
          warnings: [],
          contentBytes: "5",
          indexBytes: "1",
          themeMode: "app",
        };
        const finishLinked = () =>
          linked.resolve({
            status: "ok",
            data: {
              supported: true,
              qualified: false,
              folders: [],
              sources: [
                ready,
                ready,
                { ...ready, installationId: "b", enabled: false },
                { ...ready, installationId: "c", status: "preparing" },
              ],
            },
          });
        const finishBackend = () =>
          backend.resolve({
            items:
              mode === "cloud"
                ? [localDictionarySource("oxford", "Oxford", 1200)]
                : [],
          });
        await act(async () =>
          mode === "cloud" ? finishBackend() : finishLinked(),
        );
        expect(row).toHaveAccessibleName("Dictionaries");
        await act(async () =>
          mode === "cloud" ? finishLinked() : finishBackend(),
        );
        const count = mode === "cloud" ? 2 : 1;
        expect(await within(row).findByText(`${count} enabled`)).toBeVisible();
      } finally {
        window.noQuitLingoDesktop = bridge;
      }
    },
  );

  it("matches native mobile wordbooks and dictionaries detail grouping", async () => {
    const user = userEvent.setup();
    setSettingsViewport(true);
    settingsMocks.dictionaryListSources.mockResolvedValue({
      items: [localDictionarySource("oxford", "Oxford", 1200)],
    });

    renderSettingsPage();

    await user.click(
      await screen.findByRole("button", { name: /Shared Wordbooks/i }),
    );

    expect(
      screen.getByRole("heading", { level: 2, name: "Shared Wordbooks" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Import File")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Refresh wordbooks/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/File name becomes wordbook name/i),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/Active words total/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Back/i }));
    await user.click(screen.getByRole("button", { name: /Dictionaries/i }));

    expect(
      screen.getByRole("heading", { level: 2, name: "Dictionaries" }),
    ).toBeInTheDocument();
    expect(await screen.findByText("Oxford")).toBeInTheDocument();
    expect(screen.queryByText("Active Dictionaries")).not.toBeInTheDocument();
    expect(screen.queryByText(/Custom dictionary/i)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Scan/i }),
    ).not.toBeInTheDocument();
  });

  it("uses native-style wordbook checkboxes and dictionary reorder handles", async () => {
    const user = userEvent.setup();
    setSettingsViewport(true);
    settingsMocks.getWordbooks.mockResolvedValue({
      items: [{ id: 1, name: "Core", word_count: 12, is_active: true }],
    });
    settingsMocks.dictionaryListSources.mockResolvedValue({
      items: [
        localDictionarySource("collins", "Collins", 2000),
        localDictionarySource("ldoce", "LDOCE", 1000),
      ],
    });

    renderSettingsPage();

    await user.click(
      await screen.findByRole("button", { name: /Shared Wordbooks/i }),
    );
    expect(await screen.findByText("Core")).toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: /Core wordbook/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Enabled$/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Enable$/i }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Back/i }));
    await user.click(screen.getByRole("button", { name: /Dictionaries/i }));

    expect(
      await screen.findByRole("button", {
        name: /Reorder Collins dictionary source/i,
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Move Collins up/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Move Collins down/i }),
    ).not.toBeInTheDocument();
  });

  it("keeps desktop shared wordbooks concise with icon-only actions", async () => {
    settingsMocks.getWordbooks.mockResolvedValue({
      items: [{ id: 1, name: "Core", word_count: 12, is_active: true }],
    });

    renderSettingsPage();

    expect(
      await screen.findByRole("heading", { name: "Shared Wordbooks" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Import File")).toBeInTheDocument();
    expect(
      screen.queryByText(/File name becomes wordbook name/i),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/Active words total/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/active wordbook/i)).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Refresh wordbooks/i }),
    ).toHaveTextContent("");
    expect(
      screen.getByRole("button", { name: /Delete Core/i }),
    ).toHaveTextContent("");
  });

  it.each(["cloud", "local-only"] as const)(
    "does not report empty wordbooks until the first successful list read in %s mode",
    async (mode) => {
      const scope =
        mode === "local-only"
          ? createCacheScope("http://desktop.local", "local:wordbook-fixture")
          : createCacheScope("http://127.0.0.1:8000", "account-1");
      cache.setScope(scope);
      authService.setSessionScope(scope);
      settingsMocks.getDesktopRuntimeInfo.mockResolvedValue({
        desktopRuntimeMode: mode,
        backendMode: mode === "local-only" ? "sidecar" : "external",
      });
      let fail!: (error: Error) => void;
      const firstRead = new Promise((_resolve, reject) => {
        fail = reject;
      });
      settingsMocks.getWordbooks.mockImplementation(() => firstRead);
      renderSettingsPage();
      const wordbooks = within(
        screen
          .getByRole("button", { name: "Refresh wordbooks" })
          .closest<HTMLElement>('[data-settings-section="wordbooks"]')!,
      );
      expect(wordbooks.getByRole("status")).toHaveTextContent("Loading…");
      expect(wordbooks.queryByText(/No wordbooks yet/)).not.toBeInTheDocument();
      await waitFor(() =>
        expect(settingsMocks.getWordbooks).toHaveBeenCalled(),
      );
      await act(async () => fail(new Error("Unavailable fixture")));
      expect(
        await wordbooks.findByText(
          "We couldn't load your wordbooks. Try refreshing.",
        ),
      ).toBeInTheDocument();
      expect(wordbooks.queryByText(/No wordbooks yet/)).not.toBeInTheDocument();

      settingsMocks.getWordbooks.mockResolvedValue({ items: [] });
      await userEvent
        .setup()
        .click(wordbooks.getByRole("button", { name: "Refresh wordbooks" }));
      expect(
        await wordbooks.findByText(/No wordbooks yet/),
      ).toBeInTheDocument();
      expect(wordbooks.queryByRole("status")).not.toBeInTheDocument();
    },
  );

  it("refreshes a locally cached wordbook after its active state changes on the server", async () => {
    const user = userEvent.setup();
    const book = { id: 1, name: "Core", word_count: 12, is_active: true };
    settingsMocks.getWordbooks.mockResolvedValue({ items: [book] });
    renderSettingsPage();

    const checkbox = await screen.findByRole("checkbox", {
      name: "Core wordbook",
      checked: true,
    });
    settingsMocks.getWordbooks.mockResolvedValue({
      items: [{ ...book, is_active: false }],
    });

    await user.click(screen.getByRole("button", { name: "Refresh wordbooks" }));
    await waitFor(() => expect(checkbox).not.toBeChecked());
  });

  it("does not leave a success message below shared wordbooks after deletion", async () => {
    const user = userEvent.setup();
    let deleted = false;
    settingsMocks.getWordbooks.mockImplementation(async () => ({
      items: deleted
        ? []
        : [
            {
              id: 1,
              name: "common words sample 1",
              word_count: 12,
              is_active: true,
            },
          ],
    }));
    settingsMocks.deleteWordbook.mockImplementation(async (id, lifetime) => {
      await prepareEntries();
      const result = await userSettingsApi.deleteWordbook(id, lifetime);
      await business.runtime.flush();
      deleted = true;
      return result;
    });

    renderSettingsPage();

    await user.click(
      await screen.findByRole("button", {
        name: /Delete common words sample 1/i,
      }),
    );
    await user.click(screen.getByRole("button", { name: "Delete wordbook" }));

    expect(await screen.findByText("No wordbooks yet")).toBeInTheDocument();
    expect(
      screen.queryByText('Deleted "common words sample 1".'),
    ).not.toBeInTheDocument();
  });

  it("does not show a success message after updating active wordbooks", async () => {
    const user = userEvent.setup();
    settingsMocks.getWordbooks.mockResolvedValue({
      items: [{ id: 1, name: "Core", word_count: 12, is_active: true }],
    });

    renderSettingsPage();

    await user.click(
      await screen.findByRole("checkbox", { name: /Core wordbook/i }),
    );

    await waitFor(() => {
      expect(settingsMocks.setWordbookActive).toHaveBeenCalledWith(
        1,
        "11111111-1111-4111-8111-000000000001",
        false,
      );
    });
    expect(
      screen.queryByText("Active wordbooks updated."),
    ).not.toBeInTheDocument();
    await waitFor(async () => {
      const rows = await business.storage.query(cache.getScope()!, {
        collection: "wordbooks",
        parent: "books:en",
        limit: 10,
      });
      expect(rows.records[0].value).toMatchObject({
        item: { id: 1, is_active: false },
        deleted: false,
      });
    });
    await business.runtime.flush();
    expect(
      (
        await business.storage.checkpoint(
          cache.getScope()!,
          "vocabulary:edits:en",
        )
      )?.snapshot,
    ).toMatch(/:ack$/);
    expect(
      await business.storage.operations(cache.getScope()!, 10),
    ).toHaveLength(0);
  });

  it("reports a confirmed wordbook import even if active entries fail to refresh", async () => {
    const { container } = renderSettingsPage();
    await screen.findByText("Import File");
    const update = Promise.withResolvers<never>();
    settingsMocks.importWordbook.mockResolvedValueOnce({
      imported_count: 12,
      duplicate_count: 2,
      skipped_count: 1,
      item: { name: "Field notes" },
    });
    settingsMocks.getActiveWordbookEntries.mockReturnValueOnce(update.promise);
    const file = new File(["harbor"], "field-notes.txt", {
      type: "text/plain",
    });
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [file] },
    });

    const notices = within(
      screen.getByRole("region", { name: "Notifications" }),
    );
    const success = await notices.findByText(
      'Import complete for "Field notes": added 12; duplicates skipped 2; invalid rows skipped 1.',
    );
    await act(async () => update.reject(new Error("Entries unavailable")));
    expect(
      await notices.findByText("Wordbooks could not be refreshed."),
    ).toBeVisible();
    expect(success).toBeVisible();
    expect(
      notices.queryByText(/couldn.t import|failed to import/i),
    ).not.toBeInTheDocument();
    expect(settingsMocks.importWordbook).toHaveBeenCalledWith(file);
  });

  it("keeps import and refresh actions visually stable while active wordbooks are updating", async () => {
    const user = userEvent.setup();
    let resolveActiveWordbooks: (() => void) | undefined;
    settingsMocks.getWordbooks.mockResolvedValue({
      items: [
        { id: 1, name: "Core", word_count: 12, is_active: true },
        { id: 2, name: "Extra", word_count: 8, is_active: false },
      ],
    });
    const heldWrite = new Promise<void>((resolve) => {
      resolveActiveWordbooks = resolve;
    });
    const apply = business.storage.apply.bind(business.storage);
    vi.spyOn(business.storage, "apply").mockImplementation(
      async (scope, generation, batch) => {
        if (batch.operation?.command === "wordbooks.edit") await heldWrite;
        return apply(scope, generation, batch);
      },
    );

    renderSettingsPage();

    await user.click(
      await screen.findByRole("checkbox", { name: /Core wordbook/i }),
    );

    const importLabel = screen.getByText("Import File").closest("label");
    const refreshButton = screen.getByRole("button", {
      name: /Refresh wordbooks/i,
    });
    const deleteButton = screen.getByRole("button", { name: /Delete Core/i });
    const otherCheckbox = screen.getByRole("checkbox", {
      name: /Extra wordbook/i,
    });

    expect(importLabel).toBeVisible();
    expect(refreshButton).not.toBeDisabled();
    expect(refreshButton).toBeEnabled();
    expect(deleteButton).not.toBeDisabled();
    expect(otherCheckbox).not.toBeDisabled();
    expect(screen.queryByText("Working...")).not.toBeInTheDocument();

    await act(async () => resolveActiveWordbooks?.());
  });

  it("uses drag handles and whole-row hover for desktop active dictionaries", async () => {
    settingsMocks.globalSettings.enabledDictionarySourceIds = [
      "collins",
      "ldoce",
    ];
    settingsMocks.dictionaryListSources.mockResolvedValue({
      items: [
        localDictionarySource("collins", "Collins", 2000),
        localDictionarySource("ldoce", "LDOCE", 1000),
      ],
    });

    renderSettingsPage();

    const reorderButton = await screen.findByRole("button", {
      name: /Reorder Collins dictionary source/i,
    });
    const sourceCheckbox = screen.getByRole("checkbox", {
      name: /Collins dictionary source/i,
    });

    expect(reorderButton).toBeInTheDocument();
    expect(reorderButton).toBeEnabled();
    expect(sourceCheckbox).toBeEnabled();
    expect(
      screen.queryByRole("button", { name: /Move Collins up/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Move Collins down/i }),
    ).not.toBeInTheDocument();
  });

  it("uses dnd-kit sortable handles for desktop dictionary rows", async () => {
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

    expect(
      await screen.findByRole("button", {
        name: /reorder local collins dictionary source/i,
      }),
    ).toHaveAttribute("aria-roledescription", "sortable");
  });

  it("uses dnd-kit sortable handles on mobile web", async () => {
    const user = userEvent.setup();
    setSettingsViewport(true);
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
    await user.click(
      await screen.findByRole("button", { name: /Dictionaries/i }),
    );
    await screen.findByRole("checkbox", {
      name: /local collins dictionary source/i,
    });

    expect(
      screen.getByRole("button", {
        name: /reorder local collins dictionary source/i,
      }),
    ).toHaveAttribute("aria-roledescription", "sortable");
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
      await screen.findByRole("button", { name: "Mark only, no replay" }),
    );

    const option = await screen.findByRole("button", {
      name: /1 total play/i,
    });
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

    const source = await screen.findByRole("checkbox", {
      name: /free ecdict dictionary source/i,
    });
    expect(source).toBeInTheDocument();
    expect(source).toHaveAttribute("aria-description", "Online dictionary");
    expect(
      container.querySelector("[data-dictionary-source-list]"),
    ).toContainElement(source);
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

  it("saves the accessible WordWise Learning toggle through the shared preference", async () => {
    renderSettingsPage();
    expect(
      screen.queryByRole("button", {
        name: /for phrases that aren’t highlighted/,
      }),
    ).not.toBeInTheDocument();
    const toggle = screen.getByRole("button", {
      name: "WordWise reading hints",
    });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    await userEvent.setup().click(toggle);
    expect(settingsMocks.updateSetting).toHaveBeenCalledWith(
      "readingWordWiseEnabled",
      true,
    );
  });

  it.each([false, true])(
    "saves the WordWise collocation scope independently (current: %s)",
    async (value) => {
      settingsMocks.globalSettings.readingWordWiseEnabled = true;
      settingsMocks.globalSettings.readingWordWiseIncludeUnhighlightedCollocations =
        value;
      renderSettingsPage();
      const toggle = screen.getByRole("button", {
        name: "Also show definitions for phrases that aren’t highlighted",
      });
      expect(toggle).toHaveAttribute("aria-pressed", String(value));
      await userEvent.setup().click(toggle);
      expect(settingsMocks.updateSetting).toHaveBeenCalledWith(
        "readingWordWiseIncludeUnhighlightedCollocations",
        !value,
      );
      expect(
        screen.getByRole("button", { name: "WordWise reading hints" }),
      ).toHaveAttribute("aria-pressed", "true");
    },
  );
  it("counts total plays and turns off replay without changing the subtitle preference", async () => {
    settingsMocks.globalSettings.unclearMarkAutoReplayCount = 1;
    settingsMocks.globalSettings.unclearMarkRevealContextOnFinalReplay = true;
    const user = userEvent.setup();
    renderSettingsPage();
    expect(
      screen.getByRole("button", { name: /on the last play/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "1 total play" }));
    await user.click(
      screen.getByRole("button", { name: "Mark only, no replay" }),
    );
    expect(settingsMocks.updateSetting).toHaveBeenCalledWith(
      "unclearMarkAutoReplayCount",
      0,
    );
    expect(settingsMocks.updateSetting).not.toHaveBeenCalledWith(
      "unclearMarkRevealContextOnFinalReplay",
      expect.anything(),
    );
  });

  it("preserves account dictionary selections when device dictionaries are available", async () => {
    settingsMocks.globalSettings.enabledDictionarySourceIds = ["first"];
    const request = vi.fn(
      async (
        _operation: LocalDictionaryRequest,
      ): Promise<LocalDictionaryResponse> => ({
        status: "ok",
        data: {
          supported: true,
          qualified: false,
          folders: [],
          sources: [],
        },
      }),
    );
    const originalBridge = window.noQuitLingoDesktop;
    window.noQuitLingoDesktop = {
      ...originalBridge,
      localDictionaries: {
        available: true,
        request,
        subscribe: () => () => undefined,
      },
    } as NonNullable<Window["noQuitLingoDesktop"]>;
    settingsMocks.dictionaryListSources.mockResolvedValue({
      items: ["first", "second"].map((id) => ({
        source_id: id,
        display_name: `Cloud ${id}`,
        kind: "free",
        format: "ecdict",
        capabilities: ["entry"],
        status: "ready",
        entry_count: 10,
        artifact_version: 1,
        license: { redistributable: true },
      })),
    });
    try {
      renderSettingsPage();
      const first = await screen.findByRole("checkbox", {
        name: "Cloud first dictionary source",
      });
      expect(first).toHaveAttribute("aria-checked", "true");
      const second = screen.getByRole("checkbox", {
        name: "Cloud second dictionary source",
      });
      expect(second).toHaveAttribute("aria-checked", "false");
      await waitFor(() => expect(second).toBeEnabled());
      await userEvent.setup().click(second);
      await waitFor(() =>
        expect(settingsMocks.updateSetting).toHaveBeenCalledWith(
          "enabledDictionarySourceIds",
          ["first", "second"],
        ),
      );
      expect(
        screen.queryByRole("dialog", { name: "Allow online lookup" }),
      ).toBeNull();
      expect(
        request.mock.calls.some(
          ([operation]) =>
            (operation as LocalDictionaryRequest)?.operation !== "catalog",
        ),
      ).toBe(false);
    } finally {
      window.noQuitLingoDesktop = originalBridge;
    }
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
    expect(localCheckbox).toHaveAttribute("aria-checked", "false");
    // Bootstrap used React's real clock. Only replace the debounce timers, not
    // performance/animation scheduling, and await completion of the interaction.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    await act(async () => {
      // Bootstrap can replace a row between findByRole and this interaction.
      // Click the current accessible control, not a detached earlier element.
      fireEvent.click(
        screen.getByRole("checkbox", {
          name: /local collins dictionary source/i,
        }),
      );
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
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    await act(async () => {
      fireEvent.click(localCheckbox);
    });
    const updatedLdoceCheckbox = screen.getByRole("checkbox", {
      name: /local ldoce dictionary source/i,
    });
    await act(async () => {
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

  it("computes dictionary sources in the order selected with sortable drag", () => {
    expect(
      reorderDictionarySourceSelection(
        ["free_ecdict", "local_collins", "local_ldoce"],
        ["free_ecdict", "local_collins", "local_ldoce"],
        "local_collins",
        "free_ecdict",
      ),
    ).toEqual(["local_collins", "free_ecdict", "local_ldoce"]);
  });

  it("reactivates a dictionary at its previous custom position", () => {
    const readySourceIds = ["free_ecdict", "local_collins", "local_ldoce"];
    const preferredOrder = reorderDictionarySourceSelection(
      readySourceIds,
      readySourceIds,
      "local_collins",
      "free_ecdict",
    );
    const disabled = setDictionarySourceSelectionEnabled(
      preferredOrder,
      readySourceIds,
      "local_collins",
      false,
      preferredOrder,
    );
    const reenabled = setDictionarySourceSelectionEnabled(
      disabled,
      readySourceIds,
      "local_collins",
      true,
      preferredOrder,
    );

    expect(reenabled).toEqual(["local_collins", "free_ecdict", "local_ldoce"]);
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
      logPath: "C:\\Logs\\noquitlingo.log",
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
      await screen.findByText(
        /enable dictionary import on your self-hosted server/i,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^scan$/i })).toBeNull();
    expect(settingsMocks.dictionaryListLocalImportJobs).not.toHaveBeenCalled();
  });
});
