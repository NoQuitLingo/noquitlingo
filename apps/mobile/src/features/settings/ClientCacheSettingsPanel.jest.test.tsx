import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@noquitlingo/shared/client-cache";
import { confirmNativeDialog } from "../../components/ui/nativeDialog";
import { ClientCacheSettingsPanel } from "./ClientCacheSettingsPanel";

jest.mock("../../lib/mobileClientCache", () => ({}));
jest.mock("../../components/ui/nativeDialog", () => ({
  confirmNativeDialog: jest.fn(),
}));
const confirm = jest.mocked(confirmNativeDialog);
function setup() {
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("alice");
  const invalidate = jest.spyOn(cache, "invalidateScope");
  const pages = {
    usage: jest.fn().mockResolvedValue({ entries: 2, bytes: 2048 }),
    invalidateScope: jest.fn().mockResolvedValue(true),
  };
  render(<ClientCacheSettingsPanel owners={{ cache, pages }} />);
  return { cache, invalidate, pages };
}
beforeEach(() => confirm.mockReset());

it("shows the total and clears content and pages after native confirmation", async () => {
  const { pages, invalidate } = setup();
  await screen.findByText(/This account: 2 KB · Device limit: 448 MB/);
  expect(screen.getByText("All temporary cache")).toBeTruthy();
  expect(screen.queryByText("Page images")).toBeNull();
  confirm.mockResolvedValue(true);
  fireEvent.press(
    screen.getByRole("button", { name: "Clear all temporary cache" }),
  );
  await screen.findByText(/selected temporary cache was cleared/);
  expect(pages.invalidateScope).toHaveBeenCalledWith("alice");
  expect(invalidate).toHaveBeenCalledWith("alice", undefined);
  expect(confirm).toHaveBeenCalledWith(
    expect.objectContaining({
      role: "destructive",
      message: expect.objectContaining({
        id: "settings:clientCache.confirmImages",
      }),
    }),
  );
});

it("aborts an old account confirmation and ignores a late native acceptance", async () => {
  const { cache, invalidate } = setup();
  let accept!: (confirmed: boolean) => void;
  confirm.mockImplementation(
    () =>
      new Promise<boolean>((resolve) => {
        accept = resolve;
      }),
  );
  await screen.findByRole("button", { name: "Clear all temporary cache" });
  fireEvent.press(
    screen.getByRole("button", { name: "Clear all temporary cache" }),
  );
  const signal = confirm.mock.calls[0][0].signal;
  await act(async () => {
    cache.setScope("bob");
    cache.setScope("alice");
    accept(true);
  });
  expect(signal?.aborted).toBe(true);
  expect(invalidate).not.toHaveBeenCalled();
  expect(screen.queryByText(/selected temporary cache was cleared/)).toBeNull();
});

it("keeps a direct retry when clearing fails and never renders raw errors", async () => {
  const { pages } = setup();
  pages.invalidateScope.mockRejectedValue(new Error("token secret /private"));
  confirm.mockResolvedValue(true);
  await screen.findByRole("button", { name: "Clear all temporary cache" });
  fireEvent.press(
    screen.getByRole("button", { name: "Clear all temporary cache" }),
  );
  await screen.findByText(/Clearing could not finish/);
  expect(screen.queryByText(/token secret/)).toBeNull();
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Clear all temporary cache" }),
    ).toBeEnabled(),
  );
  pages.invalidateScope.mockResolvedValue(true);
  fireEvent.press(
    screen.getByRole("button", { name: "Clear all temporary cache" }),
  );
  await screen.findByText(/selected temporary cache was cleared/);
});
