import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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
const request = vi.fn(
  async (r: LocalDictionaryRequest): Promise<LocalDictionaryResponse> => {
    if (r.operation === "enabled") catalog.sources[0].enabled = r.enabled;
    if (r.operation === "policy") catalog.policy = r.policy;
    if (r.operation === "unlink") {
      catalog.sources = [];
      catalog.folders = [];
    }
    return { status: "ok", data: structuredClone(catalog) };
  },
);
beforeEach(() => {
  catalog = makeCatalog();
  vi.clearAllMocks();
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
    fireEvent.click(source);
    await waitFor(() => expect(source).toBeChecked());
    expect(request).toHaveBeenCalledWith({
      operation: "enabled",
      installationId: "one",
      enabled: true,
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Options for Dictionary folder" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove from app" }));
    expect(
      screen.getByRole("alertdialog", { name: "Remove linked folder?" }),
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
    await screen.findByText("No folders linked.");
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
    expect(screen.getByRole("status")).toHaveTextContent("Preparing");
    expect(screen.queryByRole("button", { name: "Rebuild index" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(
      screen.getByText(
        "Accounts in this app profile share linked folders. Learning records stay account-owned.",
      ),
    ).not.toBeVisible();
    fireEvent.click(screen.getByText("Privacy and details"));
    await waitFor(() =>
      expect(
        screen.getByText(
          "Accounts in this app profile share linked folders. Learning records stay account-owned.",
        ),
      ).toBeVisible(),
    );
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
  it("does not offer folder import without native capability", () => {
    delete window.lumoraDesktop;
    const { container } = render(<DeviceDictionarySettings />);
    expect(container).toBeEmptyDOMElement();
    expect(request).not.toHaveBeenCalled();
  });
});
