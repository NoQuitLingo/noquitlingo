import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
} from "@lumoralingo/shared/client-cache";
import { createClientReadQueryClient } from "@lumoralingo/shared";
import { authService } from "@lumoralingo/api";
import "fake-indexeddb/auto";
import {
  createWebLocalFixture,
  businessJson,
  type WebLocalFixture,
} from "../test/localDataFixture";
import ReviewHub from "./ReviewHub";
import { requestReviewWorkspaceRefresh } from "./reviewWorkspace/useReviewWorkspaceData";
import { ToastProvider } from "../components/ui/Toast";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  cache: null as unknown as ClientReadCache,
  queries: null as unknown as ReturnType<typeof createClientReadQueryClient>,
}));
vi.mock("../api/auth", () => ({
  authFetch: (...args: unknown[]) => mocks.request(...args),
}));
vi.mock("../lib/webClientCache", () => ({
  getWebClientCache: () => mocks.cache,
  getWebClientReadQueryClient: () => mocks.queries.client,
}));
vi.mock(
  "../components/CachedImage",
  () => import("../test/uncachedImageViewMock"),
);
let local: WebLocalFixture;
let failedModes: Set<string>;
const payload = (path: string) => {
  if (path.startsWith("/api/review/queue")) return { count: 2, items: [] };
  if (path.startsWith("/api/reading-review/queue"))
    return {
      due_count: 1,
      total_count: 1,
      items: [
        {
          id: 12,
          unit_source_id: "epub:book:0",
          title: "Chapter 1",
          metadata: {},
        },
      ],
    };
  if (path === "/api/podcast-review/inventory")
    return {
      due_count: 0,
      new_count: 0,
      pending_sync_count: 0,
      upload_failed_count: 0,
      first_due_clip: null,
      first_new_clip: null,
    };
  throw new Error("Unexpected request");
};
beforeEach(async () => {
  mocks.cache = new ClientReadCache(createMemoryCacheStorage());
  mocks.cache.setScope(createCacheScope("https://review.test", "a"));
  mocks.queries = createClientReadQueryClient(mocks.cache);
  vi.spyOn(authService, "getSessionScope").mockImplementation(() =>
    mocks.cache.getScope(),
  );
  local = await createWebLocalFixture(mocks.cache);
  failedModes = new Set();
  mocks.request.mockReset();
  mocks.request.mockImplementation(async (path: string) => {
    if ([...failedModes].some((mode) => path.includes(mode)))
      throw new Error("private upstream failure");
    return businessJson(payload(path));
  });
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  local.dispose();
  mocks.queries.dispose();
  mocks.cache.dispose();
  vi.restoreAllMocks();
});
function mount(tab = "reading") {
  return render(
    <MemoryRouter initialEntries={[`/review?tab=${tab}`]}>
      <ToastProvider>
        <ReviewHub showTopNav={false} />
      </ToastProvider>
    </MemoryRouter>,
    { wrapper: local.wrapper },
  );
}
describe("Review refresh feedback", () => {
  it.each(["transport", "denied"])(
    "keeps empty Podcast preview admission distinct from live sync (%s)",
    async (failure) => {
      const empty = (path: string) => {
        if (path.startsWith("/api/review/queue"))
          return { count: 0, items: [] };
        if (path.startsWith("/api/reading-review/queue"))
          return { due_count: 0, total_count: 0, items: [] };
        return payload(path);
      };
      mocks.request.mockImplementation(async (path: string) =>
        businessJson(empty(path)),
      );
      const online = mount("podcast");
      expect(
        await screen.findByRole("heading", {
          name: "No review items right now",
        }),
      ).toBeVisible();
      online.unmount();
      mocks.request.mockImplementation(async (path: string) => {
        if (path === "/api/podcast-review/inventory") {
          if (failure === "denied") return new Response(null, { status: 403 });
          throw new Error("private upstream failure");
        }
        return businessJson(empty(path));
      });
      const restored = mount("podcast");
      const modes = within(
        screen.getByRole("navigation", { name: "Review modes" }),
      );
      if (failure === "denied") {
        expect(
          await screen.findByRole("heading", { name: "Reviews unavailable" }),
        ).toBeVisible();
        expect(
          modes.getByRole("link", { name: /Podcast Review/ }),
        ).toHaveTextContent("—");
        expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
        expect(
          screen.queryByRole("heading", { name: "Podcast queue is clear" }),
        ).toBeNull();
      } else {
        expect(
          await screen.findByRole("heading", {
            name: "Podcast queue is clear",
          }),
        ).toBeVisible();
        expect(
          modes.getByRole("link", { name: /Podcast Review/ }),
        ).toHaveTextContent("0 due · 0 new");
        expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
        expect(
          screen.getByRole("link", { name: "Open podcasts" }),
        ).toBeVisible();
      }
      expect(
        screen.queryByRole("heading", { name: "No review items right now" }),
      ).toBeNull();
      expect(screen.queryByText("private upstream failure")).toBeNull();
      if (failure === "transport") {
        restored.unmount();
        mocks.request.mockImplementation(async (path: string) =>
          businessJson(empty(path)),
        );
        mount("podcast");
        expect(
          await screen.findByRole("heading", {
            name: "No review items right now",
          }),
        ).toBeVisible();
      }
    },
  );

  it("does not change a usable Article layout when Podcast refresh fails", async () => {
    failedModes.add("podcast-review");
    const view = mount();
    expect(
      await screen.findByRole("button", { name: "Continue article review" }),
    ).toBeVisible();
    await waitFor(() =>
      expect(
        mocks.request.mock.calls.filter(([path]) =>
          path.includes("podcast-review"),
        ),
      ).toHaveLength(2),
    );
    expect(screen.queryByText("Review queues are unavailable")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    const cover = view.container.querySelector("[data-review-cover]");
    await act(async () => requestReviewWorkspaceRefresh());
    await waitFor(() =>
      expect(
        mocks.request.mock.calls.filter(([path]) =>
          path.includes("podcast-review"),
        ).length,
      ).toBeGreaterThan(2),
    );
    expect(view.container.querySelector("[data-review-cover]")).toBe(cover);
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText("private upstream failure")).toBeNull();
  });

  it("offers recovery only for the selected missing queue and a safe notice for failed explicit retry", async () => {
    failedModes.add("reading-review");
    mount();
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByRole("status")).toBeNull();
    await userEvent.setup().click(retry);
    expect(await screen.findByRole("status")).toBeVisible();
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.queryByText("private upstream failure")).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
  });

  it("uses a popup instead of an inline warning when the live Article launch fails", async () => {
    const view = mount();
    const start = await screen.findByRole("button", {
      name: "Continue article review",
    });
    const cover = view.container.querySelector("[data-review-cover]");
    failedModes.add("reading-review");
    await userEvent.setup().click(start);
    expect(await screen.findByRole("status")).toBeVisible();
    expect(start).toBeEnabled();
    expect(view.container.querySelector("[data-review-cover]")).toBe(cover);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("private upstream failure")).toBeNull();
  });
});
