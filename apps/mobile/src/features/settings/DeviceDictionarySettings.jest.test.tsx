import React from "react";
import { AppState } from "react-native";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import type { DictionarySourceSummary } from "@noquitlingo/api";
import { DictionarySourceSettingsSection } from "./DictionarySourceSettingsSection";
import type {
  LocalDictionaryRequest,
  LocalDictionaryResponse,
  DeviceCatalog,
} from "@noquitlingo/shared/local-dictionaries";
import { DeviceDictionarySettings } from "./DeviceDictionarySettings";
import { localDictionaryPort } from "../../../modules/local-dictionaries";
import * as nativeDialogs from "../../components/ui/nativeDialog";
import { NativeDialogHost } from "../../components/ui/NativeDialogHost";
import type { NativeDialogRendererProps } from "../../components/ui/NativeDialogRenderer.types";
import {
  getActiveNativeNotice,
  resetNativeNoticesForTests,
} from "../../components/ui/nativeNotice";
jest.mock("../../../modules/local-dictionaries", () => ({
  isLocalDictionaryAvailable: () => true,
  localDictionaryPort: {
    available: true,
    request: jest.fn(),
    subscribe: () => () => undefined,
  },
}));
// Keep the actual queue and hosts; Expo's Jest views omit native text and actions.
jest.mock("../../components/ui/ConfirmationSheet", () =>
  jest.requireActual("../../components/ui/ConfirmationSheet.tsx"),
);
jest.mock(
  "react-native-safe-area-context",
  () => require("react-native-safe-area-context/jest/mock").default,
);
jest.mock("../../components/ui/NativeDialogRenderer", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    NativeDialogRenderer: ({ request, visible }: NativeDialogRendererProps) =>
      visible ? <Text accessibilityRole="alert">{request.title}</Text> : null,
  };
});
jest.mock("@expo/ui/community/bottom-sheet", () => {
  const React = jest.requireActual("react");
  const { View } = jest.requireActual("react-native");
  return {
    __esModule: true,
    default: ({
      children,
      index,
    }: {
      children: React.ReactNode;
      index: number;
    }) => (index >= 0 ? React.createElement(View, null, children) : null),
  };
});
jest.mock("lucide-react-native", () => ({
  Check: () => null,
  ChevronRight: () => null,
  Cloud: () => null,
  FolderPlus: () => null,
  HardDrive: () => null,
  GripVertical: () => null,
  MoreHorizontal: () => null,
  X: () => null,
}));
jest.mock("react-native-sortables", () => {
  const React = jest.requireActual("react");
  const { View } = jest.requireActual("react-native");
  return {
    __esModule: true,
    default: {
      Handle: ({ children }: { children: React.ReactNode }) => children,
      Grid: ({
        data,
        renderItem,
        onDragStart,
        onDragEnd,
        onActiveItemDropped,
      }: {
        data: Array<DeviceCatalog["sources"][number] | DictionarySourceSummary>;
        renderItem: (args: {
          item: DeviceCatalog["sources"][number] | DictionarySourceSummary;
          index: number;
        }) => React.ReactNode;
        onDragStart: () => void;
        onDragEnd: (args: unknown) => void;
        onActiveItemDropped: () => void;
      }) =>
        React.createElement(
          View,
          {
            testID: "sortable-grid",
            onDragStart,
            onDragEnd,
            onActiveItemDropped,
          },
          data.map((item, index) =>
            React.createElement(
              React.Fragment,
              {
                key:
                  "installationId" in item
                    ? item.installationId
                    : item.source_id,
              },
              renderItem({ item, index }),
            ),
          ),
        ),
    },
  };
});
const makeCatalog = (): DeviceCatalog => ({
  supported: true,
  qualified: false,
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
const confirm = jest.spyOn(nativeDialogs, "confirmNativeDialog");
const originalAppState = Object.getOwnPropertyDescriptor(
  AppState,
  "currentState",
);
beforeEach(() => {
  jest.clearAllMocks();
  resetNativeNoticesForTests();
  catalog = makeCatalog();
  request.mockImplementation(
    async (r: LocalDictionaryRequest): Promise<LocalDictionaryResponse> => {
      if (r.operation === "enabled")
        catalog.sources = catalog.sources.map((s) =>
          s.installationId === r.installationId
            ? { ...s, enabled: r.enabled }
            : s,
        );
      if (r.operation === "theme")
        catalog.sources = catalog.sources.map((s) =>
          s.installationId === r.installationId
            ? { ...s, themeMode: r.themeMode }
            : s,
        );
      if (r.operation === "order")
        catalog.sources = catalog.sources.map((s) => ({
          ...s,
          order: r.installationIds.indexOf(s.installationId),
        }));
      return { status: "ok", data: JSON.parse(JSON.stringify(catalog)) };
    },
  );
});
afterEach(() => {
  act(() => nativeDialogs.resetNativeDialogsForTests());
  if (originalAppState)
    Object.defineProperty(AppState, "currentState", originalAppState);
});
afterAll(() => confirm.mockRestore());
const onlineFixtures: DictionarySourceSummary[] = ["one", "two"].map((id) => ({
  source_id: `server-${id}`,
  display_name: `Online ${id}`,
  kind: "free",
  format: "ecdict",
  capabilities: ["entry"],
  status: "ready",
  entry_count: 10,
  artifact_version: 1,
  license: { redistributable: true },
}));
function UnifiedSettings({
  saveOnline,
}: {
  saveOnline: (ids: string[]) => Promise<void> | void;
}) {
  const [selected, setSelected] = React.useState(["server-one", "server-two"]);
  return (
    <DeviceDictionarySettings
      onlineSources={{
        hasSources: true,
        content: () => (
          <DictionarySourceSettingsSection
            embedded
            dictionaryMessage=""
            dictionarySources={onlineFixtures}
            enabledDictionarySourceIds={selected}
            onSetEnabledDictionarySourceIds={async (ids) => {
              await saveOnline(ids);
              setSelected(ids);
            }}
          />
        ),
      }}
    />
  );
}
const folderOptions = async () => {
  Object.defineProperty(AppState, "currentState", {
    configurable: true,
    value: "active",
  });
  const { unmount } = render(
    <>
      <NativeDialogHost />
      <DeviceDictionarySettings />
    </>,
  );
  await screen.findByText("Local Dictionary");
  fireEvent.press(screen.getByRole("button", { name: "Linked folders" }));
  fireEvent.press(
    screen.getByRole("button", { name: "Options for Dictionary folder" }),
  );
  const options = within(screen.getByTestId("dictionary-options-sheet"));
  return {
    unmount,
    options,
    remove: options.getByRole("button", { name: "Remove from app" }),
  };
};
describe("independent device dictionary settings", () => {
  it("leaves the folder picker uncluttered and notices just the newly selected empty folder", async () => {
    let finish!: (result: LocalDictionaryResponse) => void;
    const held = new Promise<LocalDictionaryResponse>((resolve) => {
      finish = resolve;
    });
    request.mockImplementation(async (r) =>
      r.operation === "link" ? held : { status: "ok", data: catalog },
    );
    render(<DeviceDictionarySettings />);
    await screen.findByText("Local Dictionary");
    const add = screen.getByRole("button", { name: "Link dictionary folder" });
    fireEvent.press(add);
    await waitFor(() => expect(add).toBeDisabled());
    expect(screen.queryByTestId("dictionary-operation-progress")).toBeNull();
    const link = request.mock.calls.find(([r]) => r.operation === "link")?.[0];
    if (link?.operation !== "link") throw new Error("Expected folder link");
    catalog = {
      ...catalog,
      folders: [
        ...catalog.folders,
        { folderId: "empty", label: "Empty", status: "ready" },
      ],
      operation: {
        requestId: link.requestId,
        folderId: "empty",
        phase: "complete",
        partial: false,
      },
    };
    await act(async () => finish({ status: "ok", data: catalog }));
    expect(getActiveNativeNotice()).toMatchObject({
      message: { id: "dictionary:linked.noDictionaries" },
    });
    expect(screen.queryByText(/No MDX\/MDD dictionaries found/)).toBeNull();
    expect(screen.getByText("Local Dictionary")).toBeTruthy();
  });

  it("requires explicit resource assignment instead of treating browsing as consent", async () => {
    request.mockImplementation(async (r) => {
      if (r.operation === "resources-list")
        return {
          status: "ok",
          data: {
            installationId: "local",
            grantRevision: "grant1",
            assignments: [],
            directory: r.directory,
            entries: [
              { kind: "file", path: "A.mdd" },
              { kind: "directory", path: "shared" },
            ],
          },
        };
      if (r.operation === "resources-assign")
        catalog.sources[0].resourceGrantRevision = "grant2";
      return { status: "ok", data: JSON.parse(JSON.stringify(catalog)) };
    });
    render(<DeviceDictionarySettings />);
    fireEvent.press(
      await screen.findByRole("button", {
        name: "Options for Local Dictionary",
      }),
    );
    fireEvent.press(screen.getByRole("button", { name: "Review resources" }));
    const file = await screen.findByRole("checkbox", { name: "A.mdd" });
    expect(file).not.toBeChecked();
    expect(request).not.toHaveBeenCalledWith(
      expect.objectContaining({ operation: "resources-assign" }),
    );
    fireEvent.press(file);
    fireEvent.press(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Resource access saved.");
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "resources-assign",
        installationId: "local",
        grantRevision: "grant1",
        assignments: [{ kind: "file", path: "A.mdd" }],
      }),
    );
  });

  it("presents one removal confirmation inside folder options and stays there on Cancel", async () => {
    const { options, remove } = await folderOptions();
    fireEvent.press(remove);
    fireEvent.press(remove);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(nativeDialogs.getActiveNativeDialog()?.role).toBe("destructive");
    const dialog = within(options.getByTestId("native-dialog-overlay"));
    expect(screen.getByText("Remove linked folder?")).toBeVisible();
    expect(
      dialog.getByText(
        "Remove “Dictionary folder” and app-owned indexes. Keep original files and learning records.",
      ),
    ).toBeVisible();
    act(() => {
      void nativeDialogs.showNativeAlert({ title: "Next alert" });
    });
    fireEvent.press(dialog.getByRole("button", { name: "Cancel" }));
    expect(await options.findByText("Next alert")).toBeVisible();
    expect(remove).toBeVisible();
    expect(request.mock.calls.some(([r]) => r.operation === "unlink")).toBe(
      false,
    );
  });
  it("unlinks only the confirmed folder once and returns the next alert to the root host", async () => {
    const { options, remove } = await folderOptions();
    fireEvent.press(remove);
    const dialog = within(options.getByTestId("native-dialog-overlay"));
    act(() => {
      void nativeDialogs.showNativeAlert({ title: "Next alert" });
    });
    fireEvent.press(dialog.getByRole("button", { name: "Remove from app" }));
    expect(await screen.findByText("Next alert")).toBeVisible();
    expect(screen.queryByTestId("dictionary-options-sheet")).toBeNull();
    expect(
      request.mock.calls.filter(([r]) => r.operation === "unlink"),
    ).toEqual([[{ operation: "unlink", folderId: "folder" }]]);
  });
  it.each(["close", "unmount"])(
    "dismisses only the confirmation on Back and aborts a queued retry on %s",
    async (action) => {
      const { options, remove, unmount } = await folderOptions();
      fireEvent.press(remove);
      await act(async () => {
        fireEvent(options.getByTestId("confirmation-modal"), "requestClose");
      });
      expect(remove).toBeVisible();
      fireEvent.press(remove);
      const signal = confirm.mock.calls[1][0].signal!;
      if (action === "close") {
        fireEvent.press(options.getByRole("button", { name: "Close" }));
      } else {
        unmount();
      }
      expect(signal.aborted).toBe(true);
      expect(request.mock.calls.some(([r]) => r.operation === "unlink")).toBe(
        false,
      );
    },
  );
  it("keeps copy concise and opens options outside the page layout", async () => {
    render(<DeviceDictionarySettings />);
    await screen.findByRole("checkbox", { name: "Local Dictionary" });
    const toolbar = within(screen.getByTestId("dictionary-settings-toolbar"));
    expect(toolbar.getByText("Dictionaries")).toBeVisible();
    expect(toolbar.getByText("Add")).toBeVisible();
    expect(screen.queryByText("On this device")).toBeNull();
    expect(
      screen.queryByText("MDX/MDD originals stay on this device."),
    ).toBeNull();
    expect(screen.queryByText("Privacy and details")).toBeNull();
    expect(screen.queryByText("Local only")).toBeNull();
    expect(screen.queryByText("Selected online sources")).toBeNull();
    expect(screen.queryByText("Rebuild index")).toBeNull();
    expect(screen.queryByText("Reconnect folder")).toBeNull();
    expect(screen.queryByText("Remove from app")).toBeNull();
    expect(screen.queryByText("App theme")).toBeNull();
    fireEvent.press(
      screen.getByRole("button", { name: "Options for Local Dictionary" }),
    );
    expect(screen.getByTestId("dictionary-options-sheet")).toBeVisible();
    expect(
      within(screen.getByTestId("device-dictionary-settings")).queryByText(
        "App theme",
      ),
    ).toBeNull();
    expect(
      screen.getByRole("radio", { name: "App theme" }).props.accessibilityState
        .checked,
    ).toBe(true);
    expect(screen.queryByText("Move earlier")).toBeNull();
    expect(screen.queryByText("Move later")).toBeNull();
    expect(request.mock.calls.every(([r]) => r.operation === "catalog")).toBe(
      true,
    );
  });
  it("shows setup guidance only for an empty list", async () => {
    catalog.folders = [];
    catalog.sources = [];
    render(<DeviceDictionarySettings />);
    expect(
      await screen.findByText("MDX/MDD originals stay on this device."),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Linked folders" })).toBeNull();
  });
  it("joins account sources after device sources without mixing their saved IDs", async () => {
    const saveOnline = jest.fn();
    const { unmount } = render(
      <DeviceDictionarySettings
        onlineSources={{
          hasSources: true,
          content: () => (
            <DictionarySourceSettingsSection
              embedded
              dictionaryMessage=""
              dictionarySources={[
                {
                  source_id: "server-one",
                  display_name: "Online Dictionary",
                  kind: "free",
                  format: "ecdict",
                  capabilities: ["entry"],
                  status: "ready",
                  entry_count: 10,
                  artifact_version: 1,
                  license: { redistributable: true },
                },
              ]}
              enabledDictionarySourceIds={["server-one"]}
              onSetEnabledDictionarySourceIds={saveOnline}
            />
          ),
        }}
      />,
    );
    await screen.findByRole("checkbox", { name: "Local Dictionary" });
    const list = within(screen.getByTestId("dictionary-source-list"));
    expect(
      list
        .getAllByRole("checkbox")
        .map((control) => control.props.accessibilityLabel),
    ).toEqual(["Local Dictionary", "Online Dictionary dictionary source"]);
    expect(
      list.getByRole("checkbox", { name: "Local Dictionary" }).props
        .accessibilityHint,
    ).toBe("On this device");
    expect(
      list.getByRole("checkbox", {
        name: "Online Dictionary dictionary source",
      }).props.accessibilityHint,
    ).toBe("Online dictionary");
    expect(
      screen.queryByText("MDX/MDD originals stay on this device."),
    ).toBeNull();
    fireEvent.press(list.getByRole("checkbox", { name: "Local Dictionary" }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith({
        operation: "enabled",
        installationId: "local",
        enabled: true,
      }),
    );
    fireEvent.press(
      list.getByRole("checkbox", {
        name: "Online Dictionary dictionary source",
      }),
    );
    unmount();
    expect(saveOnline).toHaveBeenCalledWith([]);
    expect(
      request.mock.calls.map(([r]) => JSON.stringify(r)).join(),
    ).not.toContain("server-one");
  });
  it("selects and retains definition appearance without page preparation or a sheet remount", async () => {
    render(<DeviceDictionarySettings />);
    await screen.findByText("Local Dictionary");
    fireEvent.press(
      screen.getByRole("button", { name: "Options for Local Dictionary" }),
    );
    const sheet = screen.getByTestId("dictionary-options-sheet");
    fireEvent.press(
      screen.getByRole("radio", { name: "Preserve dictionary colors" }),
    );
    expect(
      screen.getByRole("radio", { name: "Preserve dictionary colors" }).props
        .accessibilityState.checked,
    ).toBe(true);
    expect(
      screen.getByRole("radio", { name: "App theme" }).props.accessibilityState
        .checked,
    ).toBe(false);
    expect(screen.queryByTestId("dictionary-operation-progress")).toBeNull();
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith({
        operation: "theme",
        installationId: "local",
        themeMode: "dictionary",
      }),
    );
    expect(screen.getByTestId("dictionary-options-sheet")).toBe(sheet);
    fireEvent.press(screen.getByRole("button", { name: "Close" }));
    fireEvent.press(
      screen.getByRole("button", { name: "Options for Local Dictionary" }),
    );
    expect(
      screen.getByRole("radio", { name: "Preserve dictionary colors" }).props
        .accessibilityState.checked,
    ).toBe(true);
    expect(
      screen.getByText("Applies to definitions, not this screen."),
    ).toBeVisible();
  });
  it("updates a dictionary toggle immediately without transient page progress", async () => {
    render(<DeviceDictionarySettings />);
    await screen.findByRole("checkbox", { name: "Local Dictionary" });
    let finish!: (r: LocalDictionaryResponse) => void;
    request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    fireEvent.press(screen.getByRole("checkbox", { name: "Local Dictionary" }));
    expect(
      screen.getByRole("checkbox", { name: "Local Dictionary" }).props
        .accessibilityState.checked,
    ).toBe(true);
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith({
        operation: "enabled",
        installationId: "local",
        enabled: true,
      }),
    );
    expect(screen.queryByTestId("dictionary-operation-progress")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Link dictionary folder" }).props
        .accessibilityState.disabled,
    ).toBe(false);
    await act(async () => {
      catalog.sources[0].enabled = true;
      finish({ status: "ok", data: null });
    });
    expect(screen.queryByTestId("dictionary-operation-progress")).toBeNull();
  });
  it("uses saved online selections alongside local sources without consent or a device mutation", async () => {
    const saveOnline = jest.fn();
    const view = render(<UnifiedSettings saveOnline={saveOnline} />);
    await screen.findByText("Local Dictionary");
    const one = screen.getByRole("checkbox", {
      name: "Online one dictionary source",
    });
    const two = screen.getByRole("checkbox", {
      name: "Online two dictionary source",
    });
    expect(one).toBeChecked();
    expect(two).toBeChecked();
    fireEvent.press(one);
    expect(
      screen.getByRole("checkbox", { name: "Online one dictionary source" }),
    ).not.toBeChecked();
    expect(
      screen.getByRole("checkbox", { name: "Online two dictionary source" }),
    ).toBeChecked();
    expect(confirm).not.toHaveBeenCalled();
    expect(request.mock.calls.some(([r]) => r.operation !== "catalog")).toBe(
      false,
    );
    view.unmount();
    expect(saveOnline).toHaveBeenCalledWith(["server-two"]);
  });
  it("uses online-style drag handles across folders and saves after the drop settles", async () => {
    catalog.folders.push({
      folderId: "second-folder",
      label: "Second folder",
      status: "ready",
    });
    catalog.sources.push({
      ...catalog.sources[0],
      installationId: "second",
      folderId: "second-folder",
      title: "Second Dictionary",
      order: 1,
    });
    const onDragActiveChange = jest.fn();
    render(
      <DeviceDictionarySettings onDragActiveChange={onDragActiveChange} />,
    );
    await screen.findByRole("adjustable", {
      name: "Reorder Local Dictionary dictionary source",
    });
    const grid = screen.getByTestId("sortable-grid");
    fireEvent(grid, "dragStart");
    fireEvent(grid, "dragEnd", {
      data: [...catalog.sources].reverse(),
      fromIndex: 0,
      toIndex: 1,
    });
    expect(request.mock.calls.some(([r]) => r.operation === "order")).toBe(
      false,
    );
    fireEvent(grid, "activeItemDropped");
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith({
        operation: "order",
        installationIds: ["second", "local"],
      }),
    );
    expect(onDragActiveChange.mock.calls).toEqual([[true], [false]]);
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
