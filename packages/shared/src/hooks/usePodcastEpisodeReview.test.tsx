// @vitest-environment jsdom
import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  authService,
  type ReviewWorkspaceScope,
  type ReviewWorkspaceTask,
} from "@noquitlingo/api";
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
  learning_language: "en",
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
const load = vi.fn();
function Harness({
  scope,
  clipId,
}: {
  scope?: ReviewWorkspaceScope;
  clipId?: number;
}) {
  model = usePodcastEpisodeReview({
    cache,
    request,
    episodeId: 3,
    initialClipId: clipId,
    scope,
  });
  return null;
}
function browseTasks(...tasks: ReviewWorkspaceTask[]) {
  vi.mocked(useReviewBrowseReadModel).mockReturnValue({
    data: {
      items: tasks.map((task) => ({ id: `clip:${task.item_id}`, task })),
      hasMore: false,
      isLoading: false,
      error: null,
    },
    actions: { loadMore: vi.fn() },
  } as never);
}
beforeEach(() => {
  admitted = true;
  vi.spyOn(authService, "captureLocalAdmissionGuard").mockImplementation(
    () => () => admitted,
  );
  answer.mockReset();
  load.mockReset();
  vi.mocked(resolveReviewWorkspaceTask).mockReset();
  browseTasks(task);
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
        session: {
          id: `local:${queueKind}`,
          queue_kind: queueKind,
          status: "active",
        },
      },
      actions: { select: vi.fn(), start: vi.fn(), answer, load },
    } as never;
  });
});
afterEach(async () => {
  await act(async () => renderer?.unmount());
  vi.restoreAllMocks();
});
async function mount(scope?: ReviewWorkspaceScope) {
  await act(async () => {
    renderer = create(<Harness scope={scope} clipId={26} />);
  });
}
it("allows a due cycle even when the same clip was answered in an older new session", async () => {
  await mount();
  expect(model.data.canAnswer).toBe(true);
  expect(model.data.answeredIds.has(26)).toBe(false);
  expect(model.data.completed).toBe(false);
});
it("keeps the selected clip and its assistance after a failed save and exposes the accepted receipt only on retry", async () => {
  const receipt = { session: { items: [] } };
  answer.mockResolvedValueOnce(null).mockResolvedValueOnce(receipt);
  await mount();
  await act(async () => model.actions.markAssistance("transcript"));
  await act(async () => {
    await expect(model.actions.answer("understood")).resolves.toBeNull();
  });
  expect(model.data.answeredHere).toBe(false);
  expect(model.data.current?.task.item_id).toBe(26);
  expect(model.data.canAnswer).toBe(false);
  await act(async () => {
    await model.actions.answer("still_unclear");
  });
  expect(answer).toHaveBeenCalledTimes(1);
  load.mockResolvedValue({
    id: "local:due",
    queue_kind: "due",
    items: [{ id: 26, status: "pending", clip: { id: 26, episode_id: 3 } }],
  });
  await act(async () => {
    await model.actions.retry();
  });
  expect(model.data.canAnswer).toBe(true);
  await act(async () => {
    await expect(model.actions.answer("understood")).resolves.toBe(receipt);
  });
  expect(answer).toHaveBeenLastCalledWith("understood", { transcript: true });
  expect(model.data.answeredIds).toEqual(new Set([26]));
  expect(model.data.completed).toBe(true);
});
it("keeps the last answered clip on implicit episode entry when the catalogue reorders", async () => {
  answer.mockResolvedValue({ session: { items: [] } });
  await act(async () => {
    renderer = create(<Harness />);
  });
  await act(async () => {
    await model.actions.answer("understood");
  });
  // An earlier saved, non-due passage arrives ahead of the answered one.
  browseTasks(
    { ...task, item_id: 25, key: "podcast_clip:25", eligible: false },
    task,
  );
  await act(async () => renderer?.update(<Harness />));
  expect(model.data.completed).toBe(true);
  expect(model.data.current?.task.item_id).toBe(26);
  expect(model.data.clip?.id).toBe(26);
});
it("checks the exact original item after a lost acknowledgement, without answering again", async () => {
  answer.mockResolvedValue(null);
  await mount();
  await act(async () => {
    await model.actions.answer("understood");
  });
  expect(answer).toHaveBeenCalledWith("understood", {});
  const restored = {
    id: "local:due",
    queue_kind: "due",
    items: [
      {
        id: 26,
        status: "answered",
        position: 0,
        clip: { id: 26, episode_id: 3 },
      },
    ],
  };
  load
    .mockResolvedValueOnce({ ...restored, id: "local:different" })
    .mockResolvedValueOnce(restored);
  await act(async () => {
    await model.actions.retry();
  });
  expect(model.data.needsAnswerCheck).toBe(true);
  await act(async () => {
    await model.actions.retry();
  });
  expect(load).toHaveBeenCalledWith(false, "local:due");
  expect(model.data.needsAnswerCheck).toBe(false);
  expect(model.data.completed).toBe(true);
  expect(model.data.answeredHere).toBe(true);
  expect(answer).toHaveBeenCalledTimes(1);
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
  await act(async () =>
    renderer?.update(<Harness scope={scope} clipId={26} />),
  );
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
