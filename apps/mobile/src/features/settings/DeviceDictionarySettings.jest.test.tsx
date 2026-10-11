import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import type { DictionarySourceSummary } from "@lumoralingo/api";
import { DictionarySourceSettingsSection } from "./DictionarySourceSettingsSection";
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
      if (r.operation === "policy") catalog.policy = r.policy;
      if (r.operation === "order")
        catalog.sources = catalog.sources.map((s) => ({
          ...s,
          order: r.installationIds.indexOf(s.installationId),
        }));
      return { status: "ok", data: JSON.parse(JSON.stringify(catalog)) };
    },
  );
  confirm.mockResolvedValue(false);
});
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
        content: (onlineLookup) => (
          <DictionarySourceSettingsSection
            embedded
            onlineLookup={onlineLookup}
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
  await screen.findByText("Local Dictionary");
  fireEvent.press(screen.getByRole("button", { name: "Linked folders" }));
  fireEvent.press(
    screen.getByRole("button", { name: "Options for Dictionary folder" }),
  );
};
describe("independent device dictionary settings", () => {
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
    catalog.policy = "selected-online";
    const saveOnline = jest.fn();
    const { unmount } = render(
      <DeviceDictionarySettings
        onlineSources={{
          hasSources: true,
          content: (onlineLookup) => (
            <DictionarySourceSettingsSection
              embedded
              onlineLookup={onlineLookup}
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
  it("keeps blocked online sources unchecked and changes nothing when consent is declined", async () => {
    const saveOnline = jest.fn();
    render(<UnifiedSettings saveOnline={saveOnline} />);
    await screen.findByText("Local Dictionary");
    expect(screen.queryByRole("switch")).toBeNull();
    const online = screen.getByRole("checkbox", {
      name: "Online one dictionary source",
    });
    expect(online.props.accessibilityState.checked).toBe(false);
    fireEvent.press(online);
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Allow online lookup",
        message:
          "Uses selected online sources and lookup features; words may be sent online.",
      }),
    );
    expect(saveOnline).not.toHaveBeenCalled();
    expect(request.mock.calls.some(([r]) => r.operation === "policy")).toBe(
      false,
    );
  });
  it("saves only the checked cloud source before authorizing lookup and returns to local-only when the last is unchecked", async () => {
    confirm.mockResolvedValue(true);
    const saveOnline = jest.fn(() => {
      expect(request.mock.calls.some(([r]) => r.operation === "policy")).toBe(
        false,
      );
    });
    const view = render(<UnifiedSettings saveOnline={saveOnline} />);
    await screen.findByText("Local Dictionary");
    fireEvent.press(
      screen.getByRole("checkbox", { name: "Online one dictionary source" }),
    );
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith({
        operation: "policy",
        policy: "selected-online",
      }),
    );
    expect(saveOnline).toHaveBeenCalledWith(["server-one"]);
    expect(
      screen.getByRole("checkbox", { name: "Online one dictionary source" })
        .props.accessibilityState.checked,
    ).toBe(true);
    expect(
      screen.getByRole("checkbox", { name: "Online two dictionary source" })
        .props.accessibilityState.checked,
    ).toBe(false);
    expect(screen.queryByTestId("dictionary-operation-progress")).toBeNull();
    saveOnline.mockImplementation(() => undefined);
    fireEvent.press(
      screen.getByRole("checkbox", { name: "Online one dictionary source" }),
    );
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith({
        operation: "policy",
        policy: "local-only",
      }),
    );
    view.unmount();
    expect(saveOnline).toHaveBeenLastCalledWith([]);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(
      request.mock.calls.map(([r]) => JSON.stringify(r)).join(),
    ).not.toContain("server-one");
  });
  it("does not authorize a consent dialog after the settings screen leaves", async () => {
    let finish!: (accepted: boolean) => void;
    confirm.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const saveOnline = jest.fn();
    const view = render(<UnifiedSettings saveOnline={saveOnline} />);
    await screen.findByText("Local Dictionary");
    fireEvent.press(
      screen.getByRole("checkbox", { name: "Online one dictionary source" }),
    );
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    view.unmount();
    await act(async () => finish(true));
    expect(saveOnline).not.toHaveBeenCalled();
    expect(request.mock.calls.some(([r]) => r.operation === "policy")).toBe(
      false,
    );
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
