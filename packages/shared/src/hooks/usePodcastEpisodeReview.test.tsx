// @vitest-environment jsdom
import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  authService,
  type ReviewWorkspaceScope,
  type ReviewWorkspaceTask,
} from "@lumoralingo/api";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import { usePodcastEpisodeReview } from "./usePodcastEpisodeReview";
import {
  resolveReviewWorkspaceTask,
  useReviewBrowseReadModel,
} from "./useReviewBrowseReadModel";
import { usePodcastReview } from "./usePodcastReview";

vi.mock("./useReviewBrowseReadModel", async (original) => ({
  ...(await original<typeof import("./useReviewBrowseReadModel")>()),
  useReviewBrowseReadModel: vi.fn(),
  resolveReviewWorkspaceTask: vi.fn(),
}));
vi.mock("./usePodcastReview", () => ({ usePodcastReview: vi.fn() }));
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const cache = {} as ClientReadCache;
const request = vi.fn();
const task: ReviewWorkspaceTask = {
  key: "podcast_clip:26",
  kind: "podcast_clip",
  item_id: 26,
  source_id: "feed:1",
  unit_id: "episode:3",
  eligible: true,
  cycle: 0,
  queue_kind: "due",
  due_at: "2026-01-01T00:00:00Z",
};
let model: ReturnType<typeof usePodcastEpisodeReview>;
let renderer: ReactTestRenderer | undefined;
let admitted = true;
const answer = vi.fn();
function Harness({ scope }: { scope?: ReviewWorkspaceScope }) {
  model = usePodcastEpisodeReview({
    cache,
    request,
    episodeId: 3,
    initialClipId: 26,
    scope,
  });
  return null;
}
beforeEach(() => {
  admitted = true;
  vi.spyOn(authService, "captureLocalAdmissionGuard").mockImplementation(
    () => () => admitted,
  );
  answer.mockReset();
  vi.mocked(resolveReviewWorkspaceTask).mockReset();
  vi.mocked(useReviewBrowseReadModel).mockReturnValue({
    data: {
      items: [{ id: "clip:26", task }],
      hasMore: false,
      isLoading: false,
      error: null,
    },
    actions: { loadMore: vi.fn() },
  } as never);
  vi.mocked(usePodcastReview).mockImplementation(({ queueKind } = {}) => {
    const item = {
      id: 26,
      status: queueKind === "due" ? "pending" : "answered",
      position: 0,
      clip: { id: 26, episode_id: 3 },
    };
    return {
      data: {
        currentItem: item,
        items: [item],
        loading: false,
        submitting: false,
        error: null,
        session: { status: "active" },
      },
      actions: { select: vi.fn(), start: vi.fn(), answer, load: vi.fn() },
    } as never;
  });
});
afterEach(async () => {
  await act(async () => renderer?.unmount());
  vi.restoreAllMocks();
});
async function mount(scope?: ReviewWorkspaceScope) {
  await act(async () => {
    renderer = create(<Harness scope={scope} />);
  });
}
it("allows a due cycle even when the same clip was answered in an older new session", async () => {
  await mount();
  expect(model.data.canAnswer).toBe(true);
  expect(model.data.answeredIds.has(26)).toBe(false);
  expect(model.data.completed).toBe(false);
});
it("only continues across episodes for an explicitly retained browse scope", async () => {
  await mount();
  await expect(model.actions.continueScope()).resolves.toBeNull();
  expect(resolveReviewWorkspaceTask).not.toHaveBeenCalled();
  const scope = {
    category: "podcast" as const,
    source_id: "feed:1",
    query: "economy",
  };
  await act(async () => renderer?.update(<Harness scope={scope} />));
  const next = {
    ...task,
    item_id: 40,
    key: "podcast_clip:40",
    unit_id: "episode:9",
  };
  vi.mocked(resolveReviewWorkspaceTask).mockResolvedValue(next);
  await act(async () => {
    await expect(model.actions.continueScope()).resolves.toEqual(next);
  });
  expect(resolveReviewWorkspaceTask).toHaveBeenCalledWith(cache, scope, {
    request,
    excludeUnits: new Set(["episode:3"]),
    refresh: true,
  });
  expect(answer).not.toHaveBeenCalled();
});
it("retires a continuation when admission changes and allows an explicit retry", async () => {
  await mount({ category: "podcast" });
  let resolve!: (value: ReviewWorkspaceTask | null) => void;
  vi.mocked(resolveReviewWorkspaceTask).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  let continuation!: ReturnType<typeof model.actions.continueScope>;
  await act(async () => {
    continuation = model.actions.continueScope();
  });
  admitted = false;
  await act(async () => {
    resolve({ ...task, unit_id: "episode:9" });
    await expect(continuation).resolves.toBeNull();
  });
  admitted = true;
  vi.mocked(resolveReviewWorkspaceTask).mockResolvedValue(null);
  await act(async () => {
    await model.actions.continueScope();
  });
  expect(model.data.scopeFinished).toBe(true);
  expect(model.data.canContinueScope).toBe(false);
});
