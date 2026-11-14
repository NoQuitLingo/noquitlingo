import * as React from "react";
import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import {
  useReviewSentenceHelp,
  type ReviewSentenceHelpTarget,
} from "./useReviewSentenceHelp";
import type { ContextualLookupStreamHandlers } from "../contextualLookup/contracts";

vi.mock("@lumoralingo/api", () => ({
  authService: { captureLocalAdmissionGuard: () => () => true },
}));
vi.mock("../localData/features/savedResults", () => ({
  openSavedTextResult: async () => null,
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

it("waits for accepted Forgot before follow-up, and preserves the draft on failure", async () => {
  let accept!: (ok: boolean) => void;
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
      target,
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
  act(() => renderer.unmount());
});

it("retires an awaited gate and late explanation chunks when selection changes", async () => {
  let selected = target;
  let accept!: (ok: boolean) => void;
  const beforeReveal = () =>
    new Promise<boolean>((resolve) => {
      accept = resolve;
    });
  let handlers!: ContextualLookupStreamHandlers;
  const cleanup = vi.fn();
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
  act(() => {
    request = help.requestStage(3);
  });
  await act(async () => {
    accept(true);
    expect(await request).toBe(true);
  });
  act(() => {
    handlers.onEvent({ type: "chunk", content: "Current explanation" });
  });
  expect(help.results[3]).toBe("Current explanation");
  act(() => {
    selected = target;
    renderer.update(<Harness />);
    handlers.onEvent({ type: "chunk", content: "late text" });
  });
  expect(cleanup).toHaveBeenCalled();
  expect(help.results).toEqual({});
  act(() => renderer.unmount());
});
