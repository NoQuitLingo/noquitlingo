// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { authService } from "@lumoralingo/api";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import { getWebI18nRuntime } from "../../i18n/webI18n";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  openFilePicker: vi.fn(),
  uploads: true,
  loading: false,
  items: [] as {
    id: string;
    title: string;
    filename?: string;
    page_count: number;
  }[],
  cache: null as unknown as ClientReadCache,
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
vi.mock("@lumoralingo/shared", async (load) => ({
  ...(await load<typeof import("@lumoralingo/shared")>()),
  useComicLibraryReadModel: () => ({
    data: {
      items: mocks.items,
      hasContent: !mocks.loading,
      hasState: true,
      isLoading: mocks.loading,
      isRefreshing: false,
      failure: null,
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
  getWebClientReadQueryClient: () => ({}),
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
import { coverOverlayActionMenuButtonClass } from "../shared/coverActionStyles";

beforeEach(() => {
  mocks.uploads = true;
  mocks.loading = false;
  mocks.openFilePicker.mockReset();
  mocks.items = [];
  mocks.cache = new ClientReadCache(createMemoryCacheStorage());
  mocks.cache.setScope("comic-account");
});
afterEach(() => {
  cleanup();
  mocks.cache.dispose();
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
it("uses Four Points in cover slots while the comic catalog is loading", () => {
  mocks.loading = true;
  view();
  expect(
    screen
      .getByRole("status", { name: /Loading/ })
      .querySelector(".cover-reveal-points"),
  ).not.toBeNull();
});

it("opens the production picker with an explicit Comic destination", () => {
  view();
  fireEvent.click(screen.getByRole("button", { name: "Add files" }));
  expect(mocks.openFilePicker).toHaveBeenCalledExactlyOnceWith("comic");
  expect(
    screen.getByText("Comics: CBZ, CBR, ZIP, RAR, or image-page EPUB."),
  ).not.toBeNull();
});
it("uses a compact cover-corner removal button and the exact comic ID without opening the reader", async () => {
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
  const remove = screen.getByRole("button", {
    name: "Remove Readable Comic from your library",
  });
  expect(remove.parentElement?.tagName).toBe("ARTICLE");
  expect(remove.textContent).toBe("");
  expect(remove.title).toBe(
    getWebI18nRuntime().t("content:libraryRemoval.action"),
  );
  for (const className of [
    "absolute",
    "end-2",
    "top-2",
    "group-hover:-translate-y-1",
    ...coverOverlayActionMenuButtonClass.split(" "),
  ]) {
    expect(remove.classList.contains(className)).toBe(true);
  }
  fireEvent.click(remove);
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
    screen.queryByRole("button", {
      name: "Remove Missing ID from your library",
    }),
  ).toBeNull();
  const remove = screen.getByRole("button", {
    name: "Remove Unreadable Comic from your library",
  });
  expect(remove.textContent).toBe("");
  expect(remove.classList.contains("top-2")).toBe(true);
  expect(remove.classList.contains("end-2")).toBe(true);
  fireEvent.click(remove);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(remove);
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
  const remove = screen.getByRole("button", {
    name: "Remove Readable Comic from your library",
  });
  fireEvent.click(remove);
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
  expect(screen.queryByRole("button", { name: "Add files" })).toBeNull();
  expect(mocks.openFilePicker).not.toHaveBeenCalled();
});
