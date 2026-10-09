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
const catalog: DeviceCatalog = {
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
};
const request = jest.mocked(localDictionaryPort.request);
const confirm = jest.mocked(confirmNativeDialog);
beforeEach(() => {
  jest.clearAllMocks();
  request.mockImplementation(
    async (_r: LocalDictionaryRequest): Promise<LocalDictionaryResponse> => ({
      status: "ok",
      data: catalog,
    }),
  );
  confirm.mockResolvedValue(false);
});
describe("independent device dictionary settings", () => {
  it("does not unlink without the scoped native confirmation", async () => {
    render(<DeviceDictionarySettings />);
    await screen.findByText("Local Dictionary");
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
    await screen.findByText("Local Dictionary");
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
    await screen.findByText("Local Dictionary");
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
});
