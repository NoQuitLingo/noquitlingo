import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import type {
  DeviceCatalog,
  LocalDictionaryRequest,
  LocalDictionaryResponse,
} from "@lumoralingo/shared/local-dictionaries";
import { DeviceDictionarySettings } from "./DeviceDictionarySettings";
import DeviceDictionarySettingsPage from "./DeviceDictionarySettingsPage";
const makeCatalog = (): DeviceCatalog => ({
  supported: true,
  qualified: false,
  policy: "local-only",
  folders: [
    { folderId: "folder", label: "Dictionary folder", status: "ready" },
  ],
  sources: [
    {
      installationId: "one",
      folderId: "folder",
      title: "Local Dictionary",
      enabled: false,
      order: 0,
      revision: "r1",
      status: "ready",
      warnings: [],
      contentBytes: "100",
      indexBytes: "10",
      themeMode: "app",
    },
  ],
});
let catalog = makeCatalog();
const defaultRequest = async (
  r: LocalDictionaryRequest,
): Promise<LocalDictionaryResponse> => {
  if (r.operation === "enabled")
    catalog.sources = catalog.sources.map((s) =>
      s.installationId === r.installationId ? { ...s, enabled: r.enabled } : s,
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
  if (r.operation === "policy") catalog.policy = r.policy;
  if (r.operation === "unlink") {
    catalog.sources = [];
    catalog.folders = [];
  }
  return { status: "ok", data: structuredClone(catalog) };
};
const request = vi.fn(defaultRequest);
beforeEach(() => {
  catalog = makeCatalog();
  vi.clearAllMocks();
  request.mockImplementation(defaultRequest);
  window.lumoraDesktop = {
    localDictionaries: {
      available: true,
      request,
      subscribe: () => () => undefined,
    },
  } as unknown as NonNullable<Window["lumoraDesktop"]>;
});
afterEach(() => {
  delete window.lumoraDesktop;
});
describe("device-profile dictionary settings", () => {
  it("requires explicit resource assignment instead of treating browsing as consent", async () => {
    request.mockImplementation(async (r) => {
      if (r.operation === "resources-list")
        return {
          status: "ok",
          data: {
            installationId: "one",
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
      return { status: "ok", data: structuredClone(catalog) };
    });
    render(<DeviceDictionarySettings />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Options for Local Dictionary",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Review resources" }));
    const file = await screen.findByRole("checkbox", { name: "A.mdd" });
    expect(file).not.toBeChecked();
    expect(request).not.toHaveBeenCalledWith(
      expect.objectContaining({ operation: "resources-assign" }),
    );
    fireEvent.click(file);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Resource access saved.");
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "resources-assign",
        installationId: "one",
        grantRevision: "grant1",
        assignments: [{ kind: "file", path: "A.mdd" }],
      }),
    );
  });

  it("renders independently of remote auth/readiness and confirms unlink with the retained scope", async () => {
    render(
      <MemoryRouter>
        <DeviceDictionarySettingsPage />
      </MemoryRouter>,
    );
    const source = await screen.findByRole("checkbox", {
      name: "Local Dictionary",
    });
    expect(source).not.toBeChecked();
    expect(
      screen.queryByText("Originals: 100 bytes · Index: 10 bytes"),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Rebuild index" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Reconnect folder" }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Options for Local Dictionary" }),
    );
    expect(
      screen.getByText("Originals: 100 bytes · Index: 10 bytes"),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Close dialog" }));
    fireEvent.click(source);
    expect(source).toBeChecked();
    expect(
      document.querySelector("[data-dictionary-operation-progress]"),
    ).toBeNull();
    await waitFor(() => expect(source).toBeChecked());
    expect(request).toHaveBeenCalledWith({
      operation: "enabled",
      installationId: "one",
      enabled: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "Linked folders" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Options for Dictionary folder" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove from app" }));
    expect(
      screen.getByRole("dialog", { name: "Remove linked folder?" }),
    ).toBeVisible();
    expect(
      screen.getByText(
        "Remove “Dictionary folder” and app-owned indexes. Keep original files and learning records.",
      ),
    ).toBeVisible();
    const remove = screen
      .getAllByRole("button", { name: "Remove from app" })
      .at(-1)!;
    fireEvent.click(remove);
    await screen.findByText("MDX/MDD originals stay on this device.");
    expect(request).toHaveBeenCalledWith({
      operation: "unlink",
      folderId: "folder",
    });
    expect(
      request.mock.calls.map(([r]) => JSON.stringify(r)).join(),
    ).not.toMatch(/https?:|file:|userId|source_id|path/);
  });
  it("offers controlled direct-access failure feedback and never echoes a provider locator", async () => {
    request.mockResolvedValueOnce({ status: "ok", data: makeCatalog() });
    render(<DeviceDictionarySettings />);
    await screen.findByRole("checkbox", { name: "Local Dictionary" });
    request.mockResolvedValueOnce({ status: "error", code: "unsupported" });
    fireEvent.click(
      screen.getByRole("button", { name: "Link dictionary folder" }),
    );
    await screen.findByText(
      "This location does not support direct dictionary access. Choose a folder containing local files.",
    );
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "link",
        requestId: expect.any(String),
      }),
    );
  });
  it("keeps setup concise and exposes preparation/recovery only when needed", async () => {
    catalog.sources[0] = {
      ...catalog.sources[0],
      enabled: true,
      status: "preparing",
      indexBytes: "0",
    };
    const { unmount } = render(<DeviceDictionarySettings />);
    await screen.findByRole("checkbox", { name: "Local Dictionary" });
    expect(
      within(screen.getByRole("article")).getByRole("status"),
    ).toHaveTextContent("Preparing");
    expect(screen.queryByRole("button", { name: "Rebuild index" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByText("Privacy and details")).toBeNull();
    expect(screen.queryByText("Local only")).toBeNull();
    expect(screen.queryByText("Selected online sources")).toBeNull();
    const toolbar = within(
      document.querySelector<HTMLElement>(
        "[data-dictionary-settings-toolbar]",
      )!,
    );
    expect(
      toolbar.getByRole("heading", { name: "Dictionaries" }),
    ).toBeVisible();
    expect(
      toolbar.getByRole("button", { name: "Link dictionary folder" }),
    ).toHaveTextContent("Add");
    expect(screen.queryByText("On this device")).toBeNull();
    expect(
      screen.queryByText("MDX/MDD originals stay on this device."),
    ).toBeNull();
    expect(
      screen.queryByRole("switch", { name: "Allow online lookup" }),
    ).toBeNull();
    unmount();
    catalog.folders[0].status = "permission-required";
    catalog.sources[0].status = "permission-required";
    render(<DeviceDictionarySettings />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Reconnect folder" }),
    );
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        expect.objectContaining({ operation: "reconnect", folderId: "folder" }),
      ),
    );
  });
  it("changes appearance in an overlay without expanding or disabling the page", async () => {
    render(<DeviceDictionarySettings />);
    await screen.findByRole("checkbox", { name: "Local Dictionary" });
    fireEvent.click(
      screen.getByRole("button", { name: "Options for Local Dictionary" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Local Dictionary" });
    expect(dialog).toBeVisible();
    expect(screen.getByRole("radio", { name: "App theme" })).toBeChecked();
    fireEvent.click(
      screen.getByRole("radio", { name: "Preserve dictionary colors" }),
    );
    expect(
      screen.getByRole("radio", { name: "Preserve dictionary colors" }),
    ).toBeChecked();
    expect(screen.getByRole("radio", { name: "App theme" })).not.toBeChecked();
    expect(
      document.querySelector("[data-dictionary-operation-progress]"),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Link dictionary folder" }),
    ).not.toBeDisabled();
    expect(
      screen.getByText("Applies to definitions, not this screen."),
    ).toBeVisible();
    expect(screen.queryByText("Move earlier")).toBeNull();
    expect(screen.queryByText("Move later")).toBeNull();
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith({
        operation: "theme",
        installationId: "one",
        themeMode: "dictionary",
      }),
    );
    expect(screen.getByRole("dialog", { name: "Local Dictionary" })).toBe(
      dialog,
    );
  });
  it("requests consent from a cloud checkbox, commits the selection first, and retains no separate switch", async () => {
    const saveOnline = vi.fn(() => {
      expect(request.mock.calls.some(([r]) => r.operation === "policy")).toBe(
        false,
      );
    });
    render(
      <DeviceDictionarySettings
        onlineSources={{
          hasSources: true,
          content: (controls) => (
            <input
              type="checkbox"
              aria-label="Online Dictionary"
              checked={controls.allowed}
              disabled={!controls.ready}
              onChange={() => {
                if (controls.allowed) void controls.disable();
                else void controls.enable(() => saveOnline());
              }}
            />
          ),
        }}
      />,
    );
    await screen.findByRole("checkbox", { name: "Local Dictionary" });
    expect(screen.queryByRole("switch")).toBeNull();
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Online Dictionary" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Allow online lookup",
    });
    expect(saveOnline).not.toHaveBeenCalled();
    expect(request.mock.calls.some(([r]) => r.operation === "policy")).toBe(
      false,
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(
        screen.getByRole("checkbox", { name: "Online Dictionary" }),
      ).not.toBeDisabled(),
    );
    expect(saveOnline).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Online Dictionary" }),
    );
    fireEvent.click(
      within(
        await screen.findByRole("dialog", { name: "Allow online lookup" }),
      ).getByRole("button", { name: "Confirm" }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("checkbox", { name: "Online Dictionary" }),
      ).toBeChecked(),
    );
    expect(saveOnline).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith({
      operation: "policy",
      policy: "selected-online",
    });
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Online Dictionary" }),
    );
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith({
        operation: "policy",
        policy: "local-only",
      }),
    );
    expect(
      document.querySelector("[data-dictionary-operation-progress]"),
    ).toBeNull();
  });
  it("cancels pending online consent when its settings owner leaves", async () => {
    const saveOnline = vi.fn();
    const view = render(
      <DeviceDictionarySettings
        onlineSources={{
          hasSources: true,
          content: (controls) => (
            <button
              onClick={() => {
                void controls.enable(saveOnline);
              }}
            >
              Enable Online Dictionary
            </button>
          ),
        }}
      />,
    );
    await screen.findByRole("checkbox", { name: "Local Dictionary" });
    fireEvent.click(
      screen.getByRole("button", { name: "Enable Online Dictionary" }),
    );
    await screen.findByRole("dialog", { name: "Allow online lookup" });
    view.unmount();
    await act(async () => {
      await Promise.resolve();
    });
    expect(saveOnline).not.toHaveBeenCalled();
    expect(request.mock.calls.some(([r]) => r.operation === "policy")).toBe(
      false,
    );
  });
  it("uses the online dictionary drag-handle affordance in global source order", async () => {
    catalog.sources.push({
      ...catalog.sources[0],
      installationId: "two",
      title: "Second Dictionary",
      order: 1,
    });
    render(<DeviceDictionarySettings />);
    expect(
      await screen.findByRole("button", {
        name: "Reorder Local Dictionary dictionary source",
      }),
    ).not.toBeDisabled();
    expect(
      screen.getByRole("button", {
        name: "Reorder Second Dictionary dictionary source",
      }),
    ).not.toBeDisabled();
    expect(screen.queryByText("Move earlier")).toBeNull();
    expect(screen.queryByText("Move later")).toBeNull();
    expect(
      screen
        .getAllByRole("checkbox")
        .map((control) => control.getAttribute("aria-label")),
    ).toEqual(["Local Dictionary", "Second Dictionary"]);
  });
  it("renders device and online choices in one list without sending online IDs to the device port", async () => {
    catalog.policy = "selected-online";
    const saveOnline = vi.fn();
    render(
      <DeviceDictionarySettings
        onlineSources={{
          hasSources: true,
          content: () => (
            <input
              type="checkbox"
              aria-label="Online Dictionary"
              aria-description="Online dictionary"
              defaultChecked
              onChange={() => saveOnline(["server-one"])}
            />
          ),
        }}
      />,
    );
    await screen.findByRole("checkbox", { name: "Local Dictionary" });
    const list = within(
      document.querySelector<HTMLElement>("[data-dictionary-source-list]")!,
    );
    expect(
      list
        .getAllByRole("checkbox")
        .map((control) => control.getAttribute("aria-label")),
    ).toEqual(["Local Dictionary", "Online Dictionary"]);
    expect(
      list.getByRole("checkbox", { name: "Local Dictionary" }),
    ).toHaveAttribute("aria-description", "On this device");
    fireEvent.click(list.getByRole("checkbox", { name: "Online Dictionary" }));
    expect(saveOnline).toHaveBeenCalledWith(["server-one"]);
    expect(
      request.mock.calls.map(([r]) => JSON.stringify(r)).join(),
    ).not.toContain("server-one");
  });
  it("keeps online management available when the device port is absent", () => {
    delete window.lumoraDesktop;
    render(
      <DeviceDictionarySettings
        onlineSources={{
          hasSources: true,
          content: () => (
            <input type="checkbox" aria-label="Online Dictionary" />
          ),
        }}
      />,
    );
    expect(
      screen.getByRole("checkbox", { name: "Online Dictionary" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Link dictionary folder" }),
    ).toBeNull();
    expect(
      screen.queryByRole("switch", { name: "Allow online lookup" }),
    ).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });
  it("does not offer folder import without native capability", () => {
    delete window.lumoraDesktop;
    const { container } = render(<DeviceDictionarySettings />);
    expect(container).toBeEmptyDOMElement();
    expect(request).not.toHaveBeenCalled();
  });
});
