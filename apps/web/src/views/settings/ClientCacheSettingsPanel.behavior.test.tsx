import { StrictMode } from "react";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import { ClientCacheSettingsPanel } from "./ClientCacheSettingsPanel";

vi.mock("../../utils/desktopBridge", () => ({
  isDesktopRuntime: () => true,
}));
afterEach(cleanup);
function setup() {
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("alice");
  const invalidate = vi.spyOn(cache, "invalidateScope");
  const covers = {
    usage: vi.fn().mockResolvedValue({ entries: 1, bytes: 1024 }),
    invalidateScope: vi.fn().mockResolvedValue(true),
  };
  render(
    <StrictMode>
      <ClientCacheSettingsPanel owners={{ cache, covers }} />
    </StrictMode>,
  );
  return { cache, invalidate, covers };
}

it("keeps pre-release audio migration out of Desktop Settings", async () => {
  setup();
  await screen.findByRole("button", { name: "Clear all temporary cache" });
  expect(
    screen.queryByRole("button", { name: "Link existing audio" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByText("Existing audio downloads"),
  ).not.toBeInTheDocument();
});

it("shows the account total and clears content and covers after confirmation", async () => {
  const { invalidate, covers } = setup();
  await screen.findByText(/This account: 1 KB · Device limit: 320 MB/);
  expect(
    screen.getByRole("heading", { name: "All temporary cache" }),
  ).toBeInTheDocument();
  expect(screen.queryByText("Home and library")).not.toBeInTheDocument();
  await userEvent.click(
    screen.getByRole("button", { name: "Clear all temporary cache" }),
  );
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByText(/temporary images/)).toBeInTheDocument();
  expect(
    within(dialog).getByText(/unsynced learning records/),
  ).toBeInTheDocument();
  expect(invalidate).not.toHaveBeenCalled();
  await userEvent.click(within(dialog).getByRole("button", { name: "Clear" }));
  await screen.findByText(/selected temporary cache was cleared/);
  expect(invalidate).toHaveBeenCalledWith("alice", undefined);
  expect(covers.invalidateScope).toHaveBeenCalledWith("alice");
});

it("cancels confirmation and retires an A→B→A confirmation without clearing", async () => {
  const { cache, invalidate } = setup();
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Clear all temporary cache" }),
    ).toBeEnabled(),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Clear all temporary cache" }),
  );
  await userEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }),
  );
  expect(invalidate).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole("button", { name: "Clear all temporary cache" }),
  );
  await act(async () => {
    cache.setScope("bob");
    cache.setScope("alice");
  });
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(invalidate).not.toHaveBeenCalled();
});

it("shows unknown sizes instead of zero and offers refresh and safe clear retry", async () => {
  const { cache, covers } = setup();
  covers.usage.mockRejectedValue(new Error("secret token=/private/path"));
  await screen.findByText(/Some cache sizes could not be read/);
  expect(screen.getByText(/This account: Unavailable/)).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByText(/Some cache sizes could not be read/);
  expect(screen.queryByText(/secret token/)).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled();
  vi.spyOn(cache, "invalidateScope").mockResolvedValue(false);
  await userEvent.click(
    screen.getByRole("button", { name: "Clear all temporary cache" }),
  );
  await userEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Clear" }),
  );
  await screen.findByText(/Clearing could not finish/);
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Clear all temporary cache" }),
    ).toBeEnabled(),
  );
});
