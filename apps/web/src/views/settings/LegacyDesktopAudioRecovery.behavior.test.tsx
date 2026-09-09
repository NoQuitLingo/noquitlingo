import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import { LegacyDesktopAudioRecovery } from "./LegacyDesktopAudioRecovery";

const state = vi.hoisted(() => ({
  desktop: true,
  prepare: vi.fn(),
  cache: null as unknown,
  current: true,
}));
vi.mock("../../utils/desktopBridge", () => ({
  isDesktopRuntime: () => state.desktop,
}));
vi.mock("../../utils/podcastOfflineStorage", () => ({
  prepareLegacyDesktopAudioRecovery: state.prepare,
}));
vi.mock("../../lib/webClientCache", () => ({
  getWebClientCache: () => state.cache,
}));
vi.mock("@lumoralingo/api", () => ({
  authService: { captureRuntimeGuard: () => () => state.current },
}));
afterEach(() => {
  cleanup();
  state.prepare.mockReset();
  state.current = true;
  state.desktop = true;
});
function setup() {
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("alice");
  state.cache = cache;
  render(<LegacyDesktopAudioRecovery />);
  return cache;
}
it("never scans automatically and requires explicit confirmation with retention copy", async () => {
  const execute = vi.fn().mockResolvedValue([1, 2]);
  state.prepare.mockReturnValue(execute);
  setup();
  expect(state.prepare).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole("button", { name: "Link existing audio" }),
  );
  expect(execute).not.toHaveBeenCalled();
  const dialog = screen.getByRole("dialog");
  expect(
    within(dialog).getByText(/will not be copied, uploaded or deleted/),
  ).toBeInTheDocument();
  await userEvent.click(
    within(dialog).getByRole("button", { name: "Link existing audio" }),
  );
  await screen.findByText("Downloads linked: 2");
  expect(execute).toHaveBeenCalledTimes(1);
});
it("cancels an A→B→A pending confirmation without associating files", async () => {
  const execute = vi.fn().mockResolvedValue([1]);
  state.prepare.mockReturnValue(execute);
  const cache = setup();
  await userEvent.click(
    screen.getByRole("button", { name: "Link existing audio" }),
  );
  await act(async () => {
    cache.setScope("bob");
    cache.setScope("alice");
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(execute).not.toHaveBeenCalled();
});
it("shows safe retry feedback and stays absent outside Desktop", async () => {
  state.prepare.mockReturnValue(
    vi.fn().mockRejectedValue(new Error("/secret/path token")),
  );
  setup();
  await userEvent.click(
    screen.getByRole("button", { name: "Link existing audio" }),
  );
  await userEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Link existing audio",
    }),
  );
  await screen.findByText(/Audio links could not be fully restored/);
  expect(screen.queryByText(/secret/)).toBeNull();
  expect(
    screen.getByRole("button", { name: "Link existing audio" }),
  ).toBeEnabled();
  cleanup();
  state.desktop = false;
  setup();
  expect(screen.queryByRole("button")).toBeNull();
});
