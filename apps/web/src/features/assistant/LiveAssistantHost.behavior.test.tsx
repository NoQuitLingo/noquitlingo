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
import LiveAssistantHost from "./LiveAssistantHost";
import { WebLabAudio } from "./WebLabAudio";

const origin = "https://learning.example";
const scope = createCacheScope(origin, "profile");
const updateSetting = vi.fn();
let savedModel: LiveAssistantModelId | null = null;
let desktopMode: "self-hosted" | "local-only" | undefined;
vi.mock("../../utils/backendEndpoint", () => ({
  resolveBackendOrigin: () => origin,
}));
vi.mock("../../context/AuthContext", () => ({
  useAuth: () => ({ isAuthenticated: true }),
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
) {
  vi.spyOn(authService, "getBaseUrl").mockReturnValue(origin);
  authService.setSessionScope(scope);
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
    getAdmission: () => ({ scope, epoch: 1 }),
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
