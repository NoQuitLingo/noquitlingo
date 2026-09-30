// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ openFilePicker: vi.fn(), uploads: true }));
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
      items: [],
      hasContent: true,
      hasState: true,
      isLoading: false,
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
  getWebClientCache: () => ({}),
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

beforeEach(() => {
  mocks.uploads = true;
  mocks.openFilePicker.mockReset();
});
afterEach(cleanup);
function view() {
  return render(
    <MemoryRouter>
      <ToastProvider>
        <ComicLibraryView />
      </ToastProvider>
    </MemoryRouter>,
  );
}
it("opens the production picker with an explicit Comic destination", () => {
  view();
  fireEvent.click(screen.getByRole("button", { name: "Add files" }));
  expect(mocks.openFilePicker).toHaveBeenCalledExactlyOnceWith("comic");
  expect(
    screen.getByText("Comics: CBZ, CBR, ZIP, RAR, or image-page EPUB."),
  ).not.toBeNull();
});
it("does not advertise a picker when the upload owner is unavailable", () => {
  mocks.uploads = false;
  view();
  expect(screen.queryByRole("button", { name: "Add files" })).toBeNull();
  expect(mocks.openFilePicker).not.toHaveBeenCalled();
});
