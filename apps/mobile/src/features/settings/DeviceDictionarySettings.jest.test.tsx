import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import type {
  LocalDictionaryRequest,
  LocalDictionaryResponse,
  DeviceCatalog,
} from "@lumoralingo/shared/local-dictionaries";
import { DeviceDictionarySettings } from "./DeviceDictionarySettings";
import { localDictionaryPort } from "../../../modules/local-dictionaries";
import { confirmNativeDialog } from "../../components/ui/nativeDialog";
jest.mock("../../../modules/local-dictionaries", () => ({
  isLocalDictionaryAvailable: () => true,
  localDictionaryPort: {
    available: true,
    request: jest.fn(),
    subscribe: () => () => undefined,
  },
}));
jest.mock("../../components/ui/nativeDialog", () => ({
  confirmNativeDialog: jest.fn(),
}));
const makeCatalog = (): DeviceCatalog => ({
  supported: true,
  qualified: false,
  policy: "local-only",
  folders: [
    { folderId: "folder", label: "Dictionary folder", status: "ready" },
  ],
  sources: [
    {
      installationId: "local",
      folderId: "folder",
      revision: "r1",
      title: "Local Dictionary",
      enabled: false,
      order: 0,
      status: "ready",
      warnings: [],
      contentBytes: "100",
      indexBytes: "10",
      themeMode: "app",
    },
  ],
});
let catalog = makeCatalog();
const request = jest.mocked(localDictionaryPort.request);
const confirm = jest.mocked(confirmNativeDialog);
beforeEach(() => {
  jest.clearAllMocks();
  catalog = makeCatalog();
  request.mockImplementation(
    async (_r: LocalDictionaryRequest): Promise<LocalDictionaryResponse> => ({
      status: "ok",
      data: catalog,
    }),
  );
  confirm.mockResolvedValue(false);
});
const folderOptions = async () => {
  await screen.findByText("Local Dictionary");
  fireEvent.press(
    screen.getByRole("button", { name: "Options for Dictionary folder" }),
  );
};
describe("independent device dictionary settings", () => {
  it("does not unlink without the scoped native confirmation", async () => {
    render(<DeviceDictionarySettings />);
    await folderOptions();
    fireEvent.press(screen.getByText("Remove from app"));
    await waitFor(() =>
      expect(confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Remove linked folder?",
          message:
            "Remove “Dictionary folder” and app-owned indexes. Keep original files and learning records.",
          role: "destructive",
          signal: expect.anything(),
        }),
      ),
    );
    expect(request.mock.calls.some(([r]) => r.operation === "unlink")).toBe(
      false,
    );
  });
  it("unlinks only its exact folder after confirmation", async () => {
    confirm.mockResolvedValue(true);
    render(<DeviceDictionarySettings />);
    await folderOptions();
    fireEvent.press(screen.getByText("Remove from app"));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith({
        operation: "unlink",
        folderId: "folder",
      }),
    );
  });
  it("cancels a queued confirmation when its screen leaves", async () => {
    let finish!: (accepted: boolean) => void;
    confirm.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { unmount } = render(<DeviceDictionarySettings />);
    await folderOptions();
    fireEvent.press(screen.getByText("Remove from app"));
    const signal = confirm.mock.calls[0][0].signal!;
    unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => {
      finish(true);
    });
    expect(request.mock.calls.some(([r]) => r.operation === "unlink")).toBe(
      false,
    );
  });
  it("shows only selection/status by default, keeping diagnostics and privacy controls behind disclosure", async () => {
    render(<DeviceDictionarySettings />);
    await screen.findByRole("switch", { name: "Local Dictionary" });
    expect(screen.queryByText("Rebuild index")).toBeNull();
    expect(screen.queryByText("Reconnect folder")).toBeNull();
    expect(screen.queryByText("Remove from app")).toBeNull();
    expect(
      screen.queryByText("Originals: 100 bytes · Index: 10 bytes"),
    ).toBeNull();
    expect(screen.queryByText("App theme")).toBeNull();
    expect(
      screen.queryByText(
        "Accounts in this app profile share linked folders. Learning records stay account-owned.",
      ),
    ).toBeNull();
    fireEvent.press(
      screen.getByRole("button", { name: "Options for Local Dictionary" }),
    );
    expect(
      screen.getByText("Originals: 100 bytes · Index: 10 bytes"),
    ).toBeVisible();
    fireEvent.press(
      screen.getByRole("button", { name: "Privacy and details" }),
    );
    expect(
      screen.getByText(
        "Accounts in this app profile share linked folders. Learning records stay account-owned.",
      ),
    ).toBeVisible();
    expect(request.mock.calls.every(([r]) => r.operation === "catalog")).toBe(
      true,
    );
  });
  it("shows automatic preparation without a build action, and reconnect only for a lost grant", async () => {
    catalog.sources[0] = {
      ...catalog.sources[0],
      enabled: true,
      status: "preparing",
      indexBytes: "0",
    };
    const { unmount } = render(<DeviceDictionarySettings />);
    await screen.findByText("Preparing");
    expect(screen.queryByText("Rebuild index")).toBeNull();
    unmount();
    catalog.folders[0].status = "permission-required";
    catalog.sources[0].status = "permission-required";
    render(<DeviceDictionarySettings />);
    fireEvent.press(
      await screen.findByRole("button", { name: "Reconnect folder" }),
    );
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        expect.objectContaining({ operation: "reconnect", folderId: "folder" }),
      ),
    );
  });
});
