// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { QueryClient } from "@tanstack/react-query";
import { authService } from "@noquitlingo/api";
import { bindClientPolicyAdmission } from "@noquitlingo/shared/client-policy";
import {
  CacheReadError,
  ClientReadCache,
  createMemoryCacheStorage,
} from "@noquitlingo/shared/client-cache";
import { setComicOcrProvider } from "../../utils/deviceComicOcr";
import { resetDeviceComicBatch } from "./deviceComicBatch";
import { getWebI18nRuntime } from "../../i18n/webI18n";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  openFilePicker: vi.fn(),
  uploads: true,
  loading: false,
  catalogFailed: false,
  items: [] as {
    id: string;
    title: string;
    filename?: string;
    page_count: number;
  }[],
  cache: null as unknown as ClientReadCache,
  query: null as unknown as QueryClient,
  connected: false,
}));
vi.mock(
  "../../features/content-upload/ContentUploadExperience",
  async (load) => ({
    ...(await load<
      typeof import("../../features/content-upload/ContentUploadExperience")
    >()),
    useOptionalWebContentUploads: () =>
      mocks.uploads ? { openFilePicker: mocks.openFilePicker } : null,
  }),
);
vi.mock("@noquitlingo/shared", async (load) => ({
  ...(await load<typeof import("@noquitlingo/shared")>()),
  useComicLibraryReadModel: () => ({
    data: {
      items: mocks.items,
      hasContent: !mocks.loading && !mocks.catalogFailed,
      hasState: true,
      isLoading: mocks.loading,
      isRefreshing: false,
      failure: mocks.catalogFailed ? new CacheReadError("unavailable") : null,
    },
    actions: { refresh: vi.fn() },
  }),
  useLibraryCollectionsReadModel: () => ({
    data: { source: null, hasDirectory: true },
    actions: { refresh: vi.fn() },
  }),
}));
vi.mock("../../lib/webClientCache", () => ({
  getWebClientCache: () => mocks.cache,
  getWebClientReadQueryClient: () => mocks.query,
}));
vi.mock("../../context/DesktopRuntimeContext", async (load) => ({
  ...(await load<typeof import("../../context/DesktopRuntimeContext")>()),
  useOptionalDesktopRuntime: () =>
    mocks.connected ? { isDesktop: true, desktopRuntimeMode: "cloud" } : null,
}));
vi.mock("../../components/layout/AppTopNav", () => ({
  default: () => <nav aria-label="App navigation" />,
}));
vi.mock("../../hooks/useFeatureEnabled", () => ({
  useFeatureEnabled: () => true,
}));
vi.mock("../../currentActivity/useDetailedActivitySource", () => ({
  useDetailedActivitySource: () => undefined,
}));
vi.mock("../../utils/analyticsTracker", () => ({ trackEvent: vi.fn() }));
import ComicLibraryView from "./ComicLibraryView";
import { ToastProvider } from "../../components/ui/Toast";

let unbind: () => void;
beforeEach(() => {
  mocks.uploads = true;
  mocks.loading = false;
  mocks.catalogFailed = false;
  mocks.openFilePicker.mockReset();
  mocks.items = [];
  mocks.connected = false;
  mocks.query = new QueryClient();
  mocks.cache = new ClientReadCache(createMemoryCacheStorage());
  mocks.cache.setScope("comic-account");
  authService.setSessionScope("comic-account");
  unbind = bindClientPolicyAdmission(mocks.cache);
});
afterEach(() => {
  cleanup();
  unbind();
  mocks.query.clear();
  mocks.cache.dispose();
  authService.setSessionScope(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
});
function LocationProbe() {
  const location = useLocation();
  return <output aria-label="current location">{location.pathname}</output>;
}
function view() {
  return render(
    <MemoryRouter initialEntries={["/comic"]}>
      <LocationProbe />
      <ToastProvider>
        <ComicLibraryView />
      </ToastProvider>
    </MemoryRouter>,
  );
}
it("offers device scanning without server jobs and keeps a cancellable batch on the shelf", async ({
  onTestFinished,
}) => {
  mocks.connected = true;
  mocks.items = [{ id: "42", title: "Four Pages", page_count: 4 }];
  const pending = Promise.withResolvers<{ installed: boolean }>();
  const status = vi.fn().mockReturnValue(pending.promise);
  vi.stubGlobal("noQuitLingoDesktop", { comicOcr: { status } });
  setComicOcrProvider("comic-account", "device");
  const fetch = vi
    .spyOn(authService, "authFetch")
    .mockImplementation(async () =>
      Response.json({
        schema_version: 1,
        backend_version: null,
        features: { ocr: { state: "unavailable", comic_item_jobs: false } },
      }),
    );
  onTestFinished(() => {
    resetDeviceComicBatch();
    vi.unstubAllGlobals();
    localStorage.clear();
  });
  view();
  fireEvent.click(
    await screen.findByRole("button", { name: "More options for Four Pages" }),
  );
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Scan whole comic on this device",
    }),
  );
  expect(status).not.toHaveBeenCalled();
  const dialog = () =>
    within(
      screen.getByRole("dialog", { name: "Scan whole comic on this device" }),
    );
  fireEvent.click(dialog().getByRole("button", { name: "OCR Scan" }));
  expect(status).toHaveBeenCalledOnce();
  fireEvent.click(dialog().getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "OCR…" }));
  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  await act(async () => pending.resolve({ installed: true }));
  expect(dialog().getByRole("status")).toHaveTextContent("OCR cancelled");
  expect(
    fetch.mock.calls.every(([path]) => path === "/api/client-capabilities"),
  ).toBe(true);
});

it("starts a connected whole-comic job and shows its progress after reopening", async () => {
  mocks.connected = true;
  const sourceId = "comic:42:0";
  mocks.items = [{ id: "42", title: "Four Pages", page_count: 4 }];
  const queued = {
    job_id: "comic-job",
    source_id: sourceId,
    status: "queued",
    progress_percent: 0,
    total_targets: 4,
    processed_targets: 0,
    ready_targets: 0,
    no_text_targets: 0,
    failed_targets: 0,
  };
  const complete = {
    ...queued,
    status: "completed",
    progress_percent: 100,
    processed_targets: 4,
    ready_targets: 3,
    no_text_targets: 1,
  };
  let job: typeof queued | null = null;
  const submit = vi.fn();
  vi.spyOn(authService, "authFetch").mockImplementation(async (path, init) => {
    if (path === "/api/client-capabilities")
      return Response.json({
        schema_version: 1,
        backend_version: null,
        features: { ocr: { state: "available", comic_item_jobs: true } },
      });
    if (String(path).startsWith("/api/content/ocr/jobs?"))
      return Response.json({ job });
    if (path === "/api/content/ocr/jobs" && init?.method === "POST") {
      submit(JSON.parse(String(init.body)));
      job = queued;
      return Response.json(queued);
    }
    throw new Error(`Unexpected comic OCR request ${path}`);
  });

  view();
  const options = await screen.findByRole("button", {
    name: "More options for Four Pages",
  });
  fireEvent.click(options);
  fireEvent.click(
    await screen.findByRole("button", { name: "Start OCR for Four Pages" }),
  );
  const scan = await screen.findByRole("button", { name: "OCR Scan" });
  await waitFor(() => expect(scan).toBeEnabled());
  vi.useFakeTimers();
  await act(async () => fireEvent.click(scan));
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    source_id: sourceId,
    scope: "item",
    trigger: "manual_item_batch",
    force: true,
  });
  const dialog = () =>
    within(screen.getByRole("dialog", { name: "OCR whole comic" }));
  expect(dialog().getByRole("status")).toHaveTextContent("OCR queued");
  fireEvent.click(dialog().getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();

  job = { ...queued, status: "processing", progress_percent: 25 };
  fireEvent.click(options);
  await act(async () =>
    fireEvent.click(
      screen.getByRole("button", { name: "Start OCR for Four Pages" }),
    ),
  );
  expect(dialog().getByRole("status")).toHaveTextContent("OCR 25%");
  expect(dialog().getByRole("button", { name: "OCR Scan" })).toBeDisabled();

  job = complete;
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(dialog().getByRole("status")).toHaveTextContent("OCR ready");
  expect(dialog().getByText("3 ready · 1 no text · 0 failed")).toBeVisible();
  await act(async () =>
    fireEvent.click(dialog().getByRole("button", { name: "OCR Retry" })),
  );
  expect(submit).toHaveBeenCalledTimes(2);

  await act(async () => {
    authService.setSessionScope("another-comic-account");
    mocks.cache.setScope("another-comic-account");
  });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("withdraws an open whole-comic action when authorization is locked", async () => {
  mocks.connected = true;
  mocks.items = [{ id: "42", title: "Four Pages", page_count: 4 }];
  const submit = vi.fn();
  vi.spyOn(authService, "authFetch").mockImplementation(async (path, init) => {
    if (path === "/api/client-capabilities")
      return Response.json({
        schema_version: 1,
        backend_version: null,
        features: {
          ocr: {
            state: submit.mock.calls.length ? "locked" : "available",
            comic_item_jobs: true,
          },
        },
      });
    if (String(path).startsWith("/api/content/ocr/jobs?"))
      return Response.json({ job: null });
    if (path === "/api/content/ocr/jobs" && init?.method === "POST") {
      submit();
      return Response.json(
        { error: "feature.unavailable", message: "Unavailable" },
        { status: 403 },
      );
    }
    throw new Error(`Unexpected comic request ${path}`);
  });
  view();
  fireEvent.click(
    await screen.findByRole("button", { name: "More options for Four Pages" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Start OCR for Four Pages" }),
  );
  expect(
    await screen.findByRole("dialog", { name: "OCR whole comic" }),
  ).toBeVisible();
  const scan = await screen.findByRole("button", { name: "OCR Scan" });
  await waitFor(() => expect(scan).toBeEnabled());
  fireEvent.click(scan);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(submit).toHaveBeenCalledTimes(1);
});

it("uses Four Points in cover slots while the comic catalog is loading", () => {
  mocks.loading = true;
  view();
  expect(
    screen
      .getByRole("status", { name: /Loading/ })
      .querySelector(".cover-reveal-points"),
  ).not.toBeNull();
  expect(screen.queryByRole("region", { name: "No comics yet" })).toBeNull();
});

it("offers only the Comic picker in the confirmed empty library", () => {
  view();
  const shelf = within(screen.getByRole("main"));
  const empty = within(shelf.getByRole("region", { name: "No comics yet" }));
  const addFiles = empty.getByRole("button", { name: "Add files" });
  expect(shelf.getAllByRole("button")).toEqual([addFiles]);
  expect(shelf.queryByRole("searchbox")).toBeNull();
  expect(shelf.queryByText("0 items")).toBeNull();
  expect(
    empty.getByText("Comics: CBZ, CBR, ZIP, RAR, or image-page EPUB."),
  ).toBeVisible();

  fireEvent.click(addFiles);
  expect(mocks.openFilePicker).toHaveBeenCalledExactlyOnceWith("comic");
});

it("keeps the catalog recovery state when Comics could not be loaded", () => {
  mocks.catalogFailed = true;
  view();

  expect(screen.getByText("Comic catalog unavailable")).toBeVisible();
  expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
  expect(screen.queryByRole("region", { name: "No comics yet" })).toBeNull();
});

it("keeps the toolbar and clear action when a Comic search has no matches", () => {
  mocks.items = [{ id: "comic-a", title: "Harbor Tales", page_count: 4 }];
  view();
  const shelf = within(screen.getByRole("main"));
  fireEvent.change(shelf.getByRole("searchbox"), {
    target: { value: "not in the shelf" },
  });

  expect(shelf.getByRole("button", { name: "Refresh library" })).toBeVisible();
  expect(shelf.queryByRole("region", { name: "No comics yet" })).toBeNull();
  fireEvent.click(shelf.getByRole("button", { name: "Show all items" }));
  expect(shelf.getByText("Harbor Tales")).toBeVisible();
});

it("removes the exact comic ID from its cover options without opening the reader", async () => {
  const itemId = " exact / comic? id ";
  mocks.items = [
    {
      id: itemId,
      title: "Readable Comic",
      filename: "not-the-id.cbz",
      page_count: 4,
    },
  ];
  const request = vi
    .spyOn(authService, "authFetch")
    .mockResolvedValue(
      Response.json({ kind: "comic", item_id: itemId, status: "removed" }),
    );
  const { container } = view();
  expect(container.querySelector("button button")).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "More options for Readable Comic" }),
  );
  fireEvent.click(
    screen.getByRole("button", {
      name: "Remove Readable Comic from your library",
    }),
  );
  expect(screen.getByLabelText("current location").textContent).toBe("/comic");
  const dialog = screen.getByRole("dialog", {
    name: getWebI18nRuntime().t("content:libraryRemoval.title"),
  });
  fireEvent.click(
    within(dialog).getByRole("button", {
      name: getWebI18nRuntime().t("content:libraryRemoval.confirm"),
    }),
  );
  await waitFor(() =>
    expect(request).toHaveBeenCalledExactlyOnceWith(
      `/api/content/library-entries/comic/${encodeURIComponent(itemId)}`,
      { method: "DELETE", signal: expect.any(AbortSignal) },
    ),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByLabelText("current location").textContent).toBe("/comic");
});

it("keeps removal available on unreadable comics, hides ID fallbacks, and safely retries", async () => {
  mocks.items = [
    { id: "broken-comic", title: "Unreadable Comic", page_count: 0 },
    { id: "", title: "Missing ID", filename: "fallback.cbz", page_count: 1 },
  ];
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const request = vi
    .spyOn(authService, "authFetch")
    .mockRejectedValueOnce(
      new Error("https://private.example/archive?token=secret"),
    )
    .mockResolvedValueOnce(
      Response.json({
        kind: "comic",
        item_id: "broken-comic",
        status: "removed",
      }),
    );
  view();
  expect(
    screen.queryByRole("button", { name: "More options for Missing ID" }),
  ).toBeNull();
  const openRemoveDialog = () => {
    fireEvent.click(
      screen.getByRole("button", { name: "More options for Unreadable Comic" }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Remove Unreadable Comic from your library",
      }),
    );
  };
  openRemoveDialog();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(request).not.toHaveBeenCalled();
  openRemoveDialog();
  const t = getWebI18nRuntime().t.bind(getWebI18nRuntime());
  fireEvent.click(
    screen.getByRole("button", { name: t("content:libraryRemoval.confirm") }),
  );
  expect((await screen.findByRole("alert")).textContent).toBe(
    t("content:libraryRemoval.failed"),
  );
  expect(document.body.textContent).not.toMatch(
    /private\.example|token=secret/,
  );
  expect(screen.getByLabelText("current location").textContent).toBe("/comic");
  const signal = request.mock.calls[0][1]?.signal;
  fireEvent.click(
    screen.getByRole("button", { name: t("content:libraryRemoval.confirm") }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1][1]?.signal).toBe(signal);
});

it("still opens the reader from the comic card after cancelling cover removal", () => {
  const itemId = "comic / readable";
  mocks.items = [{ id: itemId, title: "Readable Comic", page_count: 4 }];
  view();
  fireEvent.click(
    screen.getByRole("button", { name: "More options for Readable Comic" }),
  );
  fireEvent.click(
    screen.getByRole("button", {
      name: "Remove Readable Comic from your library",
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  const open = screen.getByText("Readable Comic").closest("button");
  expect(open).not.toBeNull();
  fireEvent.click(open!);
  expect(screen.getByLabelText("current location").textContent).toBe(
    `/comic/${encodeURIComponent(itemId)}`,
  );
});

it("does not advertise a picker when the upload owner is unavailable", () => {
  mocks.uploads = false;
  view();
  const empty = within(screen.getByRole("region", { name: "No comics yet" }));
  expect(empty.queryByRole("button")).toBeNull();
});
