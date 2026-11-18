import * as React from "react";
import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import {
  useReviewSentenceHelp,
  type ReviewSentenceHelpTarget,
} from "./useReviewSentenceHelp";
import type { ContextualLookupStreamHandlers } from "../contextualLookup/contracts";
import { openSavedTextResult } from "../localData/features/savedResults";

vi.mock("@lumoralingo/api", () => ({
  authService: { captureLocalAdmissionGuard: () => () => true },
}));
vi.mock("../localData/features/savedResults", () => ({
  openSavedTextResult: vi.fn(async () => null),
}));
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const target: ReviewSentenceHelpTarget = {
  key: "chapter:1",
  text: "Although Alice hesitated, Bob had already made up his mind.",
  sourceId: "epub:book:0",
  revision: "revision-one",
  sentenceIndex: 1,
};

const eventUuid = expect.stringMatching(
  /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
);

it("gates follow-up and records explicit confusion only after durable admission", async () => {
  vi.mocked(openSavedTextResult).mockResolvedValue(null);
  let selected = target;
  let accept!: (ok: boolean) => void;
  let acceptExposure!: (ok: boolean) => void;
  const onHelpExposure = vi.fn(
    (_kind: string, _eventId: string) =>
      new Promise<boolean>((resolve) => {
        acceptExposure = resolve;
      }),
  );
  const beforeReveal = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        accept = resolve;
      }),
  );
  const streamTurn = vi.fn(
    (_request: unknown, _handlers: ContextualLookupStreamHandlers) => vi.fn(),
  );
  let help!: ReturnType<typeof useReviewSentenceHelp>;
  function Harness() {
    help = useReviewSentenceHelp({
      target: selected,
      reviewTargetKind: "sentence",
      onHelpExposure,
      learningLanguage: "en",
      explanationLocale: "zh-CN",
      explanationClient: { streamTurn },
      followUpClient: { streamTurn },
      beforeReveal,
    });
    return null;
  }
  let renderer!: ReturnType<typeof create>;
  act(() => {
    renderer = create(<Harness />);
  });
  let result!: Promise<boolean>;
  act(() => {
    result = help.conversation.actions.submitAccepted!(
      "How do these clauses relate?",
    );
  });
  expect(streamTurn).not.toHaveBeenCalled();
  expect(help.conversation.data.canSubmit).toBe(false);
  await act(async () => {
    accept(false);
    expect(await result).toBe(false);
  });
  expect(help.conversation.data.messages).toHaveLength(0);
  act(() => {
    result = help.conversation.actions.submitAccepted!(
      "How do these clauses relate?",
    );
  });
  await act(async () => {
    accept(true);
    expect(await result).toBe(true);
  });
  expect(streamTurn).toHaveBeenCalledTimes(1);
  expect(streamTurn.mock.calls[0][0]).toMatchObject({
    context: {
      target: { kind: "sentence", text: target.text },
      source: { revision: "revision-one" },
      selection: { sentence_index: 1 },
    },
    dictionary_source_ids: [],
  });
  act(() => {
    streamTurn.mock.calls[0][1].onEvent({ type: "done" });
  });
  expect(onHelpExposure).not.toHaveBeenCalled(); // Empty replies are neutral.
  act(() => {
    result = help.reportStillUnclear();
  });
  expect(onHelpExposure).toHaveBeenLastCalledWith("still_unclear", eventUuid);
  const unclearEvent = onHelpExposure.mock.calls[0][1];
  expect(help.reportedUnclear).toBe(false);
  expect(help.gating).toBe(true);
  await act(async () => {
    acceptExposure(false);
    expect(await result).toBe(false);
  });
  expect(help.unclearError).toBe(true);
  expect(help.reportedUnclear).toBe(false);
  act(() => {
    result = help.reportStillUnclear();
  });
  await act(async () => {
    acceptExposure(true);
    expect(await result).toBe(true);
  });
  expect(help.reportedUnclear).toBe(true);
  expect(help.unclearError).toBe(false);
  expect(await help.reportStillUnclear()).toBe(false);
  expect(onHelpExposure).toHaveBeenCalledTimes(2);
  expect(onHelpExposure).toHaveBeenLastCalledWith(
    "still_unclear",
    unclearEvent,
  );
  expect(streamTurn).toHaveBeenCalledTimes(1); // No automatic provider request.

  act(() => {
    result = help.conversation.actions.submitAccepted!(
      "What does Alice imply?",
    );
  });
  await act(async () => {
    accept(true);
    expect(await result).toBe(true);
  });
  const reply = streamTurn.mock.calls[1][1];
  act(() => {
    reply.onEvent({ type: "chunk", content: " " });
  });
  expect(onHelpExposure).toHaveBeenCalledTimes(2);
  act(() => {
    reply.onEvent({ type: "chunk", content: "A partial " });
    reply.onEvent({ type: "chunk", content: "reply" });
  });
  // The owner is claimed synchronously, before exposing any buffered text.
  expect(onHelpExposure).toHaveBeenCalledTimes(3);
  expect(onHelpExposure).toHaveBeenLastCalledWith("follow_up", eventUuid);
  const firstReplyEvent = onHelpExposure.mock.calls[2][1];
  expect(help.conversation.data.messages.at(-1)?.content).toBe("");
  await act(async () => acceptExposure(true));
  expect(help.conversation.data.messages.at(-1)?.content).toBe(
    " A partial reply",
  );
  act(() => {
    reply.onTransportError({ code: "network_error", retryable: true });
    help.conversation.actions.retry(help.conversation.data.messages.at(-1)!.id);
  });
  expect(streamTurn).toHaveBeenCalledTimes(3);
  const retry = streamTurn.mock.calls[2][1];
  act(() => retry.onEvent({ type: "chunk", content: "Another response" }));
  expect(onHelpExposure).toHaveBeenLastCalledWith("follow_up", eventUuid);
  expect(onHelpExposure.mock.calls[3][1]).not.toBe(firstReplyEvent);
  await act(async () => acceptExposure(true));
  expect(help.conversation.data.messages.at(-1)?.content).toBe(
    "Another response",
  );
  act(() => {
    help.cancel();
    retry.onEvent({ type: "chunk", content: " cancelled text" });
  });
  // Conversation cancellation removes the turn, not its admitted evidence.
  expect(help.conversation.data.messages).toHaveLength(2);
  expect(onHelpExposure).toHaveBeenCalledTimes(4);

  // Remounting the same attempt retries the action, not a newly invented fact.
  act(() => renderer.unmount());
  act(() => {
    renderer = create(<Harness />);
  });
  act(() => {
    result = help.reportStillUnclear();
  });
  expect(onHelpExposure).toHaveBeenLastCalledWith(
    "still_unclear",
    unclearEvent,
  );
  await act(async () => {
    acceptExposure(true);
    expect(await result).toBe(true);
  });
  act(() => {
    selected = { ...target, key: "chapter:1:another-attempt" };
    renderer.update(<Harness />);
  });
  act(() => {
    result = help.reportStillUnclear();
  });
  expect(onHelpExposure).toHaveBeenLastCalledWith("still_unclear", eventUuid);
  expect(onHelpExposure.mock.calls.at(-1)![1]).not.toBe(unclearEvent);
  await act(async () => {
    acceptExposure(true);
    expect(await result).toBe(true);
  });
  act(() => renderer.unmount());
});

it("retires an awaited gate and late explanation chunks when selection changes", async () => {
  let selected = target;
  let accept!: (ok: boolean) => void;
  const beforeReveal = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        accept = resolve;
      }),
  );
  const readResponse = vi.fn<
    NonNullable<Awaited<ReturnType<typeof openSavedTextResult>>>["readResponse"]
  >(async () => null);
  const save = vi.fn<
    NonNullable<Awaited<ReturnType<typeof openSavedTextResult>>>["save"]
  >(async () => ({
    status: "committed",
    sequence: 1,
    collections: ["generated-results"],
  }));
  vi.mocked(openSavedTextResult).mockResolvedValue({
    read: vi.fn(async () => null),
    readResponse,
    save,
  });
  let handlers!: ContextualLookupStreamHandlers;
  const cleanup = vi.fn();
  let onHelpExposure = vi.fn(async (_kind: string, _eventId: string) => true);
  const streamTurn = vi.fn(
    (_request: unknown, next: ContextualLookupStreamHandlers) => {
      handlers = next;
      return cleanup;
    },
  );
  let help!: ReturnType<typeof useReviewSentenceHelp>;
  function Harness() {
    help = useReviewSentenceHelp({
      target: selected,
      reviewTargetKind: "word",
      onHelpExposure,
      learningLanguage: "en",
      explanationLocale: "zh-CN",
      explanationClient: { streamTurn },
      followUpClient: { streamTurn },
      beforeReveal,
    });
    return null;
  }
  let renderer!: ReturnType<typeof create>;
  act(() => {
    renderer = create(<Harness />);
  });
  let request!: Promise<boolean>;
  act(() => {
    request = help.requestStage(2);
  });
  act(() => {
    selected = {
      ...target,
      key: "chapter:2",
      sentenceIndex: 2,
      text: "A different sentence.",
    };
    renderer.update(<Harness />);
  });
  await act(async () => {
    accept(true);
    expect(await request).toBe(false);
  });
  expect(streamTurn).not.toHaveBeenCalled();
  expect(onHelpExposure).not.toHaveBeenCalled();
  beforeReveal.mockResolvedValue(true);
  await act(async () => {
    expect(await help.requestStage(1)).toBe(true);
  });
  await act(async () => {
    handlers.onEvent({ type: "chunk", content: "Current explanation" });
  });
  expect(onHelpExposure).toHaveBeenLastCalledWith("full_meaning", eventUuid);
  const originalEvent = onHelpExposure.mock.calls[0][1];
  expect(help.results[1]).toBe("Current explanation");
  expect(save).not.toHaveBeenCalled();
  act(() => handlers.onEvent({ type: "done" }));
  expect(save).toHaveBeenCalledWith("Current explanation", eventUuid);
  readResponse.mockResolvedValue({
    text: "Current explanation",
    responseId: save.mock.calls[0][1]!,
  });
  act(() => renderer.unmount());
  act(() => {
    renderer = create(<Harness />);
  });
  onHelpExposure.mockResolvedValueOnce(false);
  await act(async () => {
    expect(await help.requestStage(1)).toBe(false);
  });
  expect(help.results[1]).toBeUndefined();
  expect(onHelpExposure).toHaveBeenLastCalledWith(
    "full_meaning",
    originalEvent,
  );
  await act(async () => {
    expect(await help.requestStage(1)).toBe(true);
  });
  expect(help.results[1]).toBe("Current explanation");
  expect(onHelpExposure).toHaveBeenLastCalledWith(
    "full_meaning",
    originalEvent,
  );
  expect(streamTurn).toHaveBeenCalledTimes(1);

  act(() => {
    selected = { ...selected, key: "chapter:2:another-attempt" };
    renderer.update(<Harness />);
  });
  await act(async () => {
    expect(await help.requestStage(1)).toBe(true);
  });
  expect(onHelpExposure.mock.calls.at(-1)![1]).not.toBe(originalEvent);
  expect(streamTurn).toHaveBeenCalledTimes(1);

  readResponse.mockResolvedValue(null);
  await act(async () => {
    expect(await help.requestStage(1)).toBe(true);
  });
  await act(async () => {
    handlers.onEvent({ type: "chunk", content: "New response, same stage" });
  });
  expect(onHelpExposure).toHaveBeenLastCalledWith("full_meaning", eventUuid);
  expect(onHelpExposure.mock.calls.at(-1)![1]).not.toBe(
    onHelpExposure.mock.calls.at(-2)![1],
  );
  // A cancelled partial response is admitted but never saved as completed text.
  const cancelled = handlers;
  act(() => help.cancel());
  act(() => cancelled.onEvent({ type: "done" }));
  expect(save).toHaveBeenCalledTimes(1);
  await act(async () => {
    expect(await help.requestStage(2)).toBe(true);
  });
  await act(async () => {
    handlers.onEvent({ type: "chunk", content: "Structure hint" });
  });
  expect(onHelpExposure).toHaveBeenLastCalledWith("hint", eventUuid);
  expect(onHelpExposure).toHaveBeenCalledTimes(6);
  expect(help.results[2]).toBe("Structure hint");
  // A callback handoff must not let the old response acquire the new owner.
  const originalOwner = onHelpExposure;
  act(() => {
    onHelpExposure = vi.fn(async (_kind: string, _eventId: string) => true);
    renderer.update(<Harness />);
  });
  act(() => {
    handlers.onEvent({ type: "chunk", content: "retired owner text" });
    handlers.onEvent({ type: "done" });
  });
  expect(help.results[2]).toBe("Structure hint");
  expect(save).toHaveBeenCalledTimes(1);
  expect(onHelpExposure).not.toHaveBeenCalled();
  expect(originalOwner).toHaveBeenCalledTimes(6);
  act(() => {
    selected = target;
    renderer.update(<Harness />);
    handlers.onEvent({ type: "chunk", content: "late text" });
  });
  expect(cleanup).toHaveBeenCalled();
  expect(help.results).toEqual({});
  act(() => renderer.unmount());
});
