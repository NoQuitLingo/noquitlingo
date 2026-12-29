import * as React from "react";
import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { useSentenceHelp, type SentenceHelpTarget } from "./useSentenceHelp";
import type { ContextualLookupStreamHandlers } from "../contextualLookup/contracts";
import { openSavedTextResult } from "../localData/features/savedResults";

vi.mock("@noquitlingo/api", () => ({
  authService: { captureLocalAdmissionGuard: () => () => true },
}));
vi.mock("../localData/features/savedResults", () => ({
  openSavedTextResult: vi.fn(async () => null),
}));
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const target: SentenceHelpTarget = {
  key: "chapter:1",
  learningLanguage: "en",
  contentLanguage: "en-GB",
  text: "Although Alice hesitated, Bob had already made up his mind.",
  sourceId: "epub:book:0",
  revision: "revision-one",
  sentenceIndex: 1,
  previousSentence: "Alice asked him to wait.",
  nextSentence: "He left without her.",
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
  // This test exercises follow-ups independently of the opening explanation.
  const beforeReveal = vi.fn(async () => false);
  const deferReveal = () =>
    beforeReveal.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          accept = resolve;
        }),
    );
  const streamTurn = vi.fn(
    (_request: unknown, _handlers: ContextualLookupStreamHandlers) => vi.fn(),
  );
  let help!: ReturnType<typeof useSentenceHelp>;
  function Harness() {
    help = useSentenceHelp({
      target: selected,
      reviewTargetKind: "sentence",
      onHelpExposure,

      explanationLocale: "zh-CN",
      explanationClient: { streamTurn },
      followUpClient: { streamTurn },
      beforeReveal,
    });
    return null;
  }
  let renderer!: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(<Harness />);
  });
  let result!: Promise<boolean>;
  deferReveal();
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
  deferReveal();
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
    learning_language: "en",
    content_language: "en-GB",
    explanation_locale: "zh-CN",
    context: {
      target: { kind: "sentence", text: target.text },
      source: { revision: "revision-one" },
      selection: { sentence: target.text, sentence_index: 1 },
      scene: {
        kind: "review",
        snippets: [
          { text: target.previousSentence },
          { text: target.text },
          { text: target.nextSentence },
        ],
      },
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
  expect(streamTurn).toHaveBeenCalledTimes(1); // Still unclear sends no provider request.

  deferReveal();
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
  await act(async () => {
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
  await act(async () => {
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

it("opens on contextual help and gates streamed and cached mode changes before display", async () => {
  let acceptExposure!: (ok: boolean) => void;
  const onHelpExposure = vi.fn(
    (_kind: string, _eventId: string) =>
      new Promise<boolean>((resolve) => {
        acceptExposure = resolve;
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

  const streamTurn = vi.fn(
    (_request: unknown, _handlers: ContextualLookupStreamHandlers) => vi.fn(),
  );
  let help!: ReturnType<typeof useSentenceHelp>;
  function Harness() {
    help = useSentenceHelp({
      target,
      reviewTargetKind: "sentence",
      onHelpExposure,

      explanationLocale: "zh-CN",
      explanationClient: { streamTurn },
      beforeReveal: async () => true,
    });
    return null;
  }
  let renderer!: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(
      <React.StrictMode>
        <Harness />
      </React.StrictMode>,
    );
  });
  expect(streamTurn).toHaveBeenCalledTimes(1);
  expect(streamTurn.mock.calls[0][0]).toEqual({
    sentence: target.text,
    simplify_type: "contextual",
    workflow: "review",
    stage: 1,
    learning_language: "en",
    content_language: "en-GB",
    explanation_locale: "zh-CN",
    prev_sentence: target.previousSentence,
    next_sentence: target.nextSentence,
  });
  expect(help.mode).toBe("default");
  expect(help.explanation).toBe("");
  expect(onHelpExposure).not.toHaveBeenCalled();
  act(() => {
    const opening = streamTurn.mock.calls[0][1];
    opening.onEvent({ type: "chunk", content: " " });
    opening.onTransportError({ code: "network_error", retryable: true });
  });
  expect(help.explanation).toBe("");
  expect(onHelpExposure).not.toHaveBeenCalled();

  await act(async () => {
    expect(await help.requestMode("simple")).toBe(true);
  });
  expect(streamTurn.mock.calls[1][0]).toMatchObject({
    simplify_type: "meaning",
    stage: 3,
    learning_language: "en",
    content_language: "en-GB",
  });
  act(() => {
    const simple = streamTurn.mock.calls[1][1];
    simple.onEvent({ type: "chunk", content: "Alice was unsure. " });
    simple.onEvent({ type: "chunk", content: "Bob had decided." });
    simple.onEvent({ type: "done" });
  });
  expect(help.explanation).toBe("");
  expect(save).not.toHaveBeenCalled();
  expect(onHelpExposure).toHaveBeenCalledExactlyOnceWith(
    "full_meaning",
    eventUuid,
  );
  await act(async () => acceptExposure(true));
  expect(help.mode).toBe("simple");
  expect(help.explanation).toBe("Alice was unsure. Bob had decided.");
  expect(save).toHaveBeenCalledWith(help.explanation, eventUuid);

  // Deep dive keeps the last answer only until admitted text is available.
  await act(async () => {
    await help.requestMode("deep");
  });
  const live = streamTurn.mock.calls[2][1];
  expect(help.loading).toBe(true);
  act(() => live.onEvent({ type: "chunk", content: "尽管爱丽丝" }));
  expect(help.explanation).toBe("Alice was unsure. Bob had decided.");
  await act(async () => acceptExposure(true));
  expect(help).toMatchObject({
    displayMode: "deep",
    explanation: "尽管爱丽丝",
    streamed: true,
    loading: true,
  });
  act(() => live.onEvent({ type: "chunk", content: "犹豫不决" }));
  expect(help.explanation).toBe("尽管爱丽丝犹豫不决");
  act(() => live.onTransportError({ code: "network_error", retryable: true }));
  expect(help).toMatchObject({
    mode: "deep",
    displayMode: "simple",
    explanation: "Alice was unsure. Bob had decided.",
    loading: false,
  });
  expect(save).toHaveBeenCalledTimes(1);

  readResponse.mockResolvedValue({
    text: "尽管爱丽丝犹豫不决，鲍勃却已经作出了决定。",
    responseId: "saved-deep-answer",
  });
  let request!: Promise<boolean>;
  await act(async () => {
    request = help.requestMode("deep");
  });
  expect(help.mode).toBe("deep");
  expect(help.displayMode).toBe("simple");
  expect(help.explanation).toBe("Alice was unsure. Bob had decided.");
  expect(vi.mocked(openSavedTextResult)).toHaveBeenLastCalledWith(
    expect.objectContaining({ stage: 4, explanation_locale: "zh-CN" }),
  );
  const deepEvent = onHelpExposure.mock.calls.at(-1)![1];
  expect(onHelpExposure).toHaveBeenLastCalledWith("full_meaning", eventUuid);
  await act(async () => {
    acceptExposure(false);
    expect(await request).toBe(false);
  });
  expect(help.displayMode).toBe("simple");
  expect(help.explanation).toBe("Alice was unsure. Bob had decided.");
  await act(async () => {
    request = help.requestMode("deep");
  });
  expect(onHelpExposure).toHaveBeenLastCalledWith("full_meaning", deepEvent);
  expect(help.explanation).toBe("Alice was unsure. Bob had decided.");
  await act(async () => {
    acceptExposure(true);
    expect(await request).toBe(true);
  });
  expect(help.displayMode).toBe("deep");
  expect(help.explanation).toBe("尽管爱丽丝犹豫不决，鲍勃却已经作出了决定。");
  expect(help.streamed).toBe(false);
  expect(streamTurn).toHaveBeenCalledTimes(3);
  expect(help.conversation.data.messages).toEqual([]);
  act(() => renderer.unmount());
});

it("does not generate when consent resolves after leaving the study item", async () => {
  vi.mocked(openSavedTextResult).mockResolvedValue(null);
  let approve!: (allowed: boolean) => void;
  let allowed = false;
  const request = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        approve = resolve;
      }),
  );
  const streamTurn = vi.fn(
    (_input: unknown, handlers: ContextualLookupStreamHandlers) => {
      handlers.onEvent({
        type: "error",
        code: "ai.consent.required",
        message: "Permission required",
        retryable: false,
      });
      return vi.fn();
    },
  );
  function Harness({ open }: { open: boolean }) {
    useSentenceHelp({
      target: open ? target : null,
      sceneKind: "sentence_study",
      explanationLocale: "en-US",
      explanationClient: { streamTurn },
      generationPermission: {
        allowed,
        canUse: () => allowed,
        request,
        confirm: async () => false,
      },
      beforeReveal: async () => true,
    });
    return null;
  }
  let renderer!: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(<Harness open />);
  });
  expect(request).toHaveBeenCalledOnce();
  act(() => renderer.update(<Harness open={false} />));
  await act(async () => {
    allowed = true;
    approve(true);
  });
  expect(streamTurn).toHaveBeenCalledOnce();
  act(() => renderer.unmount());
});

it("retires an awaited opening and late explanation chunks when selection changes", async () => {
  vi.mocked(openSavedTextResult).mockResolvedValue(null);
  let selected = target;
  let accept!: (ok: boolean) => void;
  const beforeReveal = vi
    .fn(async () => true)
    .mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          accept = resolve;
        }),
    );
  const stop = vi.fn();
  const streamTurn = vi.fn(
    (_request: unknown, _handlers: ContextualLookupStreamHandlers) => stop,
  );
  let onHelpExposure = vi.fn(async (_kind: string, _eventId: string) => true);
  let help!: ReturnType<typeof useSentenceHelp>;
  function Harness() {
    help = useSentenceHelp({
      target: selected,
      reviewTargetKind: "word",
      onHelpExposure,

      explanationLocale: "zh-CN",
      explanationClient: { streamTurn },
      beforeReveal,
    });
    return null;
  }
  let renderer!: ReturnType<typeof create>;
  act(() => {
    renderer = create(<Harness />);
  });
  expect(streamTurn).not.toHaveBeenCalled();
  await act(async () => {
    selected = {
      ...target,
      key: "chapter:2",
      sentenceIndex: 2,
      text: "A different sentence.",
    };
    renderer.update(<Harness />);
  });
  await act(async () => accept(true));
  expect(streamTurn).toHaveBeenCalledTimes(1);
  expect(streamTurn.mock.calls[0][0]).toMatchObject({
    sentence: selected.text,
  });
  const response = streamTurn.mock.calls[0][1];
  const originalOwner = onHelpExposure;
  act(() => {
    onHelpExposure = vi.fn(async (_kind: string, _eventId: string) => true);
    renderer.update(<Harness />);
  });
  act(() => response.onEvent({ type: "chunk", content: "Stale response." }));
  expect(originalOwner).not.toHaveBeenCalled();
  expect(onHelpExposure).not.toHaveBeenCalled();
  expect(help.explanation).toBe("");
  act(() => renderer.unmount());
  expect(stop).toHaveBeenCalledTimes(1);
});
