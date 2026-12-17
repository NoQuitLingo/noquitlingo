import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { authService, liveAssistantApi } from "@lumoralingo/api";
import { eraseAccountStorageKeys } from "@lumoralingo/shared";
import { AssistantController } from "@lumoralingo/shared/assistant";
import {
  ClientReadCache,
  createCacheScope,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import { ToastProvider } from "../../components/ui/Toast";
import { AssistantBetaSettings } from "../../views/settings/AssistantBetaSettings";
import {
  readAssistantSettings,
  saveAssistantSettings,
} from "./assistantSettings";
import LiveAssistantHost from "./LiveAssistantHost";

const origin = "http://127.0.0.1:8000";
const scope = createCacheScope(origin, "profile");
const cache = new ClientReadCache(createMemoryCacheStorage());
vi.mock("../../lib/webClientCache", () => ({ getWebClientCache: () => cache }));
vi.mock("../../utils/backendEndpoint", () => ({
  resolveBackendOrigin: () => origin,
}));
vi.mock("../../context/AuthContext", () => ({
  useAuth: () => ({ isAuthenticated: true }),
}));
vi.mock("../../context/DesktopRuntimeContext", () => ({
  useDesktopRuntime: () => ({ isDesktop: false, loading: false }),
}));
vi.mock("@lumoralingo/shared/client-policy", () => ({
  useBetaOptInAvailable: () => true,
}));
vi.mock("../../context/GlobalContext", () => ({
  useGlobalState: () => ({
    state: {
      settings: {
        showLiveAssistantShortcut: true,
        liveAssistantProvider: null,
      },
    },
    actions: { updateSetting: vi.fn() },
  }),
}));

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

it("reveals Talk without calling and connects text-only with just the selected tools", async () => {
  cache.setScope(scope);
  vi.spyOn(authService, "getSessionScope").mockReturnValue(scope);
  vi.spyOn(liveAssistantApi, "listProviders").mockResolvedValue({
    providers: ["gemini"],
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
  await user.click(screen.getByRole("button", { name: /^Assistant tools/ }));
  await user.click(button("Select none"));
  await user.click(
    screen.getByRole("checkbox", { name: "Read device details" }),
  );
  await user.click(button("Text chat (debug)"));
  await user.click(button("Open Assistant"));
  expect(start).not.toHaveBeenCalled();
  await user.click(
    await screen.findByRole("button", { name: "Connect without mic" }),
  );
  expect(start).toHaveBeenCalledWith(
    expect.objectContaining({
      provider: "gemini",
      withMicrophone: false,
      tools: ["device_context"],
    }),
  );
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
