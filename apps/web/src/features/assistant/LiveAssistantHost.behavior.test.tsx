import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import {
  authService,
  type ClientCapabilities,
  type LiveAssistantModelId,
} from "@noquitlingo/api";
import {
  bindClientPolicyAdmission,
  ensureClientCapabilities,
  refreshClientCapabilities,
} from "@noquitlingo/shared/client-policy";
import { eraseAccountStorageKeys } from "@noquitlingo/shared";
import {
  AssistantController,
  useAssistantConnect,
  useLiveAssistantModels,
} from "@noquitlingo/shared/assistant";
import { createCacheScope } from "@noquitlingo/shared/client-cache";
import { ToastProvider } from "../../components/ui/Toast";
import { AssistantBetaSettings } from "../../views/settings/AssistantBetaSettings";
import {
  readAssistantSettings,
  saveAssistantSettings,
} from "./assistantSettings";
import AssistantLabPage from "./AssistantLabPage";
import LiveAssistantHost from "./LiveAssistantHost";
import { WebLabAudio } from "./WebLabAudio";

const origin = "https://learning.example";
const scope = createCacheScope(origin, "profile");
const updateSetting = vi.fn();
let savedModel: LiveAssistantModelId | null = null;
let desktopMode: "self-hosted" | "local-only" | undefined;
vi.mock("../../utils/backendEndpoint", () => ({
  resolveBackendOrigin: () => authService.getBaseUrl(),
}));
vi.mock("../../context/AuthContext", () => ({
  useAuth: () => ({ isAuthenticated: true, user: { id: "profile" } }),
}));
vi.mock("../../context/DesktopRuntimeContext", () => ({
  useDesktopRuntime: () => ({
    isDesktop: !!desktopMode,
    desktopRuntimeMode: desktopMode,
    loading: false,
  }),
}));
vi.mock("../../context/GlobalContext", () => ({
  useGlobalState: () => ({
    state: {
      settings: {
        showLiveAssistantShortcut: true,
        liveAssistantModel: savedModel,
      },
    },
    actions: { updateSetting },
  }),
}));

let unbind: (() => void) | undefined;
async function admit(
  feature: NonNullable<ClientCapabilities["features"]["live_assistant"]>,
  backend = origin,
) {
  const accountScope = createCacheScope(backend, "profile");
  vi.spyOn(authService, "getBaseUrl").mockReturnValue(backend);
  authService.setSessionScope(accountScope);
  vi.spyOn(authService, "authFetch").mockImplementation(async () =>
    Response.json({
      schema_version: 1,
      backend_version: null,
      features: {
        beta_opt_in: { state: "available" },
        live_assistant: feature,
      },
    }),
  );
  unbind = bindClientPolicyAdmission({
    getAdmission: () => ({ scope: accountScope, epoch: 1 }),
    subscribe: () => () => {},
  });
  await ensureClientCapabilities();
}

afterEach(() => {
  cleanup();
  unbind?.();
  unbind = undefined;
  authService.setSessionScope(null);
  savedModel = null;
  desktopMode = undefined;
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
});

it("reveals Talk without calling and connects text-only with just the selected tools", async () => {
  await admit({
    state: "available",
    surface: "api",
    models: [{ id: "gemini-4-live", provider: "gemini", name: "Gemini 4" }],
  });
  const start = vi.fn();
  vi.spyOn(AssistantController.prototype, "start").mockImplementation(
    async function (this: AssistantController, options) {
      start({ ...options, tools: this.get().selected });
    },
  );
  const user = userEvent.setup();
  const button = (name: string) => screen.getByRole("button", { name });
  render(
    <MemoryRouter initialEntries={["/settings#live-assistant"]}>
      <ToastProvider>
        <AssistantBetaSettings scope={scope} />
        <LiveAssistantHost />
      </ToastProvider>
    </MemoryRouter>,
  );
  expect(screen.queryByRole("complementary")).toBeNull();
  await user.click(button("Live Assistant"));
  const launcher = within(screen.getByRole("complementary"));
  expect(launcher.getAllByRole("button")).toEqual([
    button("Talk"),
    button("Close"),
  ]);
  expect(button("Talk")).toHaveAccessibleDescription(
    "Connect to Gemini 4 with mic",
  );
  expect(screen.queryByText(/Shows Talk without starting/)).toBeNull();
  await user.click(button("Gemini 4"));
  expect(screen.getAllByRole("button", { name: "Gemini 4" })).toHaveLength(2);
  await user.keyboard("{Escape}");
  expect(updateSetting).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: /^Assistant tools/ }));
  await user.click(button("Select none"));
  await user.click(
    screen.getByRole("checkbox", { name: "Read device details" }),
  );
  await user.click(button("Text chat (debug)"));
  await user.click(button("Open Assistant"));
  expect(start).not.toHaveBeenCalled();
  await user.click(
    await screen.findByRole("button", {
      name: "Connect to Gemini 4 without mic",
    }),
  );
  expect(start).toHaveBeenCalledWith(
    expect.objectContaining({
      provider: "gemini",
      modelId: "gemini-4-live",
      surface: "api",
      withMicrophone: false,
      tools: ["device_context"],
    }),
  );
});

const duplexOffer = {
  state: "available",
  surface: "api",
  models: [
    {
      id: "gemini-live-duplex-1",
      provider: "gemini",
      name: "Gemini Live Duplex 1",
      supports_text: false,
    },
  ],
} satisfies NonNullable<ClientCapabilities["features"]["live_assistant"]>;

it("does not fall back to a mic-free Lab call when capture is unavailable", async () => {
  await admit(duplexOffer, "http://localhost");
  render(
    <MemoryRouter>
      <ToastProvider>
        <AssistantLabPage />
      </ToastProvider>
    </MemoryRouter>,
  );
  expect(screen.getByRole("button", { name: /with mic$/ })).toBeDisabled();
  expect(screen.queryByRole("button", { name: /without mic/ })).toBeNull();
});

it.each([
  ["floating Web", false],
  ["connected Desktop Lab", true],
] as const)(
  "keeps Duplex history, camera and output mute without typed input in %s",
  async (_, lab) => {
    if (lab) desktopMode = "self-hosted";
    await admit(duplexOffer, lab ? "http://localhost" : origin);
    if (!lab) saveAssistantSettings(scope, { enabled: true, textChat: true });

    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn() } });
    vi.stubGlobal(
      "HTMLVideoElement",
      class {
        requestVideoFrameCallback() {}
      },
    );
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    vi.spyOn(WebLabAudio.prototype, "prepare").mockResolvedValue(undefined);
    const capture = vi
      .spyOn(WebLabAudio.prototype, "capture")
      .mockResolvedValue(undefined);
    vi.spyOn(authService, "getStoredAccessTokenProjection").mockResolvedValue({
      accessToken: "test",
      expiresAt: Date.now() + 180_000,
    });
    const socket = {
      readyState: 1,
      send: vi.fn(),
      close: vi.fn(),
      onopen: vi.fn(),
      onmessage: vi.fn(),
    };
    vi.stubGlobal("WebSocket", function () {
      return socket;
    });
    const button = (name: string) => screen.getByRole("button", { name });
    render(
      <MemoryRouter
        initialEntries={[lab ? "/debug/assistant-lab" : "/settings"]}
      >
        <ToastProvider>
          {lab ? <AssistantLabPage /> : <LiveAssistantHost />}
        </ToastProvider>
      </MemoryRouter>,
    );
    expect(screen.queryByRole("button", { name: /without mic/ })).toBeNull();
    await act(async () => {
      fireEvent.click(
        button(lab ? "Connect to Gemini Live Duplex 1 with mic" : "Talk"),
      );
    });
    expect(capture).not.toHaveBeenCalled();
    socket.onopen();
    const { session_id, generation } = JSON.parse(socket.send.mock.calls[0][0]);
    const receive = (type: string, fields: object) =>
      socket.onmessage({
        data: JSON.stringify({
          protocol_version: 2,
          session_id,
          generation,
          event_id: type,
          type,
          ...fields,
        }),
      });
    await act(async () => {
      receive("session.ready", {
        profile: {
          conversation_mode: "full_duplex",
          tool_mode: "native",
          playback_mode: "continuous",
          supports_camera: true,
          supports_recovery: false,
          supports_text: false,
          camera_mode: "continuous",
        },
        reconcile: [],
        camera: { max_edge: 640, max_bytes: 98304, min_interval_ms: 1000 },
      });
      receive("transcript.delta", {
        role: "user",
        utterance_id: "speech",
        text: "Read this.",
      });
      receive("tool.call", {
        call_id: "device",
        turn_id: "one",
        tool_version: 1,
        deadline_ms: Date.now() + 10_000,
        action: { name: "device_context" },
      });
    });
    expect(capture).toHaveBeenCalledOnce();
    if (!lab) fireEvent.click(button("Message Assistant"));
    expect(screen.getByText("Read this.")).toBeVisible();
    expect(screen.getByText("device_context")).toBeVisible();
    expect(screen.queryByRole("textbox", { name: /^Message/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(button("Share camera with Gemini Live")).toBeEnabled();
    fireEvent.click(button("Mute assistant audio"));
    expect(button("Unmute assistant audio")).toBeEnabled();
    expect(button("Turn off microphone")).toBeEnabled();
  },
);

it("keeps the same call through discovery expiry but honors explicit withdrawal", async () => {
  vi.useFakeTimers();
  await admit({
    state: "available",
    surface: "api",
    models: [{ id: "gemini-4-live", provider: "gemini", name: "Gemini 4" }],
  });
  saveAssistantSettings(scope, { enabled: true, textChat: true });
  // Hold the real controller in connecting without opening a device or socket.
  const prepare = vi
    .spyOn(WebLabAudio.prototype, "prepare")
    .mockImplementation(() => new Promise(() => {}));
  const stop = vi.spyOn(AssistantController.prototype, "stop");
  render(
    <MemoryRouter initialEntries={["/settings"]}>
      <ToastProvider>
        <LiveAssistantHost />
      </ToastProvider>
    </MemoryRouter>,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Connect to Gemini 4 without mic" }),
  );
  const cancel = screen.getByRole("button", { name: "Cancel connection" });
  vi.mocked(authService.authFetch).mockRejectedValue(new TypeError("blocked"));
  await act(() => vi.advanceTimersByTimeAsync(300_000));
  expect(cancel).toBeVisible();
  expect(stop).not.toHaveBeenCalled();
  expect(prepare).toHaveBeenCalledOnce();
  vi.mocked(authService.authFetch).mockResolvedValueOnce(
    Response.json({
      schema_version: 1,
      backend_version: null,
      features: {
        beta_opt_in: { state: "available" },
        live_assistant: {
          state: "available",
          surface: "api",
          models: [
            {
              id: "gpt-realtime-2.1-mini",
              provider: "openai",
              name: "Realtime Mini",
            },
          ],
        },
      },
    }),
  );
  await act(async () => {
    await refreshClientCapabilities();
  });
  expect(
    screen.queryByRole("button", { name: "Cancel connection" }),
  ).toBeNull();
  expect(stop).toHaveBeenCalled();
  expect(prepare).toHaveBeenCalledOnce();
});

it("withdraws the connected Desktop shortcut in Local-Only even with a retained offer", async () => {
  await admit({
    state: "available",
    surface: "api",
    models: [{ id: "gemini-4-live", provider: "gemini", name: "Gemini 4" }],
  });
  saveAssistantSettings(scope, { enabled: true });
  const host = () => (
    <MemoryRouter initialEntries={["/nav"]}>
      <ToastProvider>
        <LiveAssistantHost />
      </ToastProvider>
    </MemoryRouter>
  );
  desktopMode = "self-hosted";
  const view = render(host());
  expect(
    screen.getByRole("complementary", { name: "Live Assistant" }),
  ).toBeVisible();
  desktopMode = "local-only";
  view.rerender(host());
  expect(screen.queryByRole("complementary")).toBeNull();
});

it("lets users replace a stale model from the same provider with the launcher off", async () => {
  savedModel = "gpt-realtime-2.1";
  await admit({
    state: "available",
    surface: "api",
    models: [
      {
        id: "gpt-realtime-2.1-mini",
        provider: "openai",
        name: "Realtime Mini",
      },
    ],
  });
  saveAssistantSettings(scope, { enabled: true });
  const user = userEvent.setup();
  render(
    <MemoryRouter initialEntries={["/settings#live-assistant"]}>
      <ToastProvider>
        <AssistantBetaSettings scope={scope} />
        <LiveAssistantHost />
      </ToastProvider>
    </MemoryRouter>,
  );
  expect(screen.getByRole("button", { name: /open settings/i })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Live Assistant" }));
  expect(screen.queryByRole("complementary")).toBeNull();
  expect(screen.queryByRole("button", { name: /^Assistant tools/ })).toBeNull();
  expect(screen.queryByText(/Your saved model/)).toBeNull();
  expect(updateSetting).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Choose a model" }));
  await user.click(screen.getByRole("button", { name: "Realtime Mini" }));
  expect(updateSetting).toHaveBeenCalledWith(
    "liveAssistantModel",
    "gpt-realtime-2.1-mini",
  );
  expect(screen.queryByRole("complementary")).toBeNull();
});

it("only infers a sole recipient after an empty choice is confirmed and never links to hidden settings", async () => {
  const offer = {
    state: "available",
    surface: "api",
    models: [{ id: "gemini-4-live", provider: "gemini", name: "Gemini 4" }],
  } satisfies NonNullable<ClientCapabilities["features"]["live_assistant"]>;
  await admit(offer);
  const controller = { start: vi.fn() };
  const openSettings = vi.fn();
  const { result, rerender } = renderHook(
    (choice: LiveAssistantModelId | null | undefined) =>
      useAssistantConnect(
        controller,
        { enabled: true, savedModel: choice },
        openSettings,
      ),
  );
  expect(result.current.canConnect).toBe(false);
  result.current.start();
  expect(openSettings).toHaveBeenCalledOnce();
  vi.mocked(authService.authFetch).mockResolvedValueOnce(
    Response.json({
      schema_version: 1,
      backend_version: null,
      features: { live_assistant: offer },
    }),
  );
  await act(async () => {
    await refreshClientCapabilities();
  });
  rerender("gpt-live-1.1");
  expect(result.current.disabled).toBe(true);
  result.current.start();
  expect(openSettings).toHaveBeenCalledOnce();
  rerender(null);
  expect(result.current.canConnect).toBe(true);
  expect(controller.start).not.toHaveBeenCalled();
  expect(updateSetting).not.toHaveBeenCalled();
});

it("retires captured model choices when the capability is withdrawn", async () => {
  await admit({
    state: "available",
    surface: "api",
    models: [{ id: "gemini-4-live", provider: "gemini", name: "Gemini 4" }],
  });
  const { result } = renderHook(() => useLiveAssistantModels(null));
  const { isSelectable } = result.current;
  expect(isSelectable("gemini-4-live")).toBe(true);
  vi.mocked(authService.authFetch).mockResolvedValueOnce(
    Response.json({ schema_version: 1, backend_version: null, features: {} }),
  );
  await act(async () => {
    await refreshClientCapabilities();
  });
  expect(isSelectable("gemini-4-live")).toBe(false);
  expect(result.current.selectedModel).toBeNull();
});

it("erases the deleted account's grants without activating another profile or clearing another server", async () => {
  const other = createCacheScope("http://127.0.0.1:9000", "profile");
  saveAssistantSettings(scope, { enabled: true, textChat: true, tools: [] });
  saveAssistantSettings(other, { enabled: true, tools: ["device_context"] });
  expect(readAssistantSettings(createCacheScope(origin, "other")).enabled).toBe(
    false,
  );
  expect(readAssistantSettings(scope).tools).toEqual([]);
  const keys = Array.from({ length: localStorage.length }, (_, i) =>
    localStorage.key(i)!,
  );
  await eraseAccountStorageKeys(localStorage, keys, scope);
  expect(readAssistantSettings(scope)).toMatchObject({
    enabled: false,
    textChat: false,
  });
  expect(readAssistantSettings(other)).toMatchObject({
    enabled: true,
    tools: ["device_context"],
  });
});
