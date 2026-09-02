import * as React from "react";
import { act, create } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";

import { freezeContextualLookupSession } from "../buildSession";
import type {
  ContextualLookupSession,
  ContextualLookupStreamClient,
  ContextualLookupStreamHandlers,
  ContextualLookupTurnRequest,
} from "../contracts";
import {
  useContextualLookupConversation,
  type ContextualLookupTelemetryEvent,
} from "../useContextualLookupConversation";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function session(sentence = "The rule was opaque.", sentenceIndex = 2) {
  return freezeContextualLookupSession({
    text: "opaque",
    sentence,
    sceneKind: "reading",
    source: {
      sourceType: "epub",
      resourceId: "article-1",
      sourceId: `article-1:${sentenceIndex}`,
    },
    location: { sentenceIndex },
  })!;
}

function fakeStreamClient() {
  const turns: Array<{
    request: ContextualLookupTurnRequest;
    handlers: ContextualLookupStreamHandlers;
    cleanup: ReturnType<typeof vi.fn>;
  }> = [];
  const client: ContextualLookupStreamClient = {
    streamTurn(request, handlers) {
      const cleanup = vi.fn();
      turns.push({ request, handlers, cleanup });
      return cleanup;
    },
  };
  return { client, turns };
}

type HarnessProps = {
  lookupSession: ContextualLookupSession | null;
  streamClient?: ContextualLookupStreamClient;
  initialExplanation?: string;
  settled?: boolean;
  dictionarySourceIds?: string[];
  maxTurns?: number;
  onTelemetry?: (event: ContextualLookupTelemetryEvent) => void;
};

function renderHarness(initialProps: HarnessProps) {
  let props = initialProps;
  let hook!: ReturnType<typeof useContextualLookupConversation>;

  function Harness() {
    hook = useContextualLookupConversation({
      session: props.lookupSession,
      streamClient: props.streamClient,
      initialExplanation: props.initialExplanation || "",
      initialExplanationSettled: props.settled ?? true,
      dictionarySourceIds: props.dictionarySourceIds,
      maxTurns: props.maxTurns,
      onTelemetry: props.onTelemetry,
    });
    return null;
  }

  let renderer: ReturnType<typeof create>;
  act(() => {
    renderer = create(<Harness />);
  });

  return {
    get hook() {
      return hook;
    },
    update(next: Partial<HarnessProps>) {
      props = { ...props, ...next };
      act(() => renderer.update(<Harness />));
    },
    unmount() {
      act(() => renderer.unmount());
    },
  };
}

describe("useContextualLookupConversation", () => {
  it("submits generated context, streams chunks, and reads the final initial explanation ref", () => {
    const { client, turns } = fakeStreamClient();
    const harness = renderHarness({
      lookupSession: session(),
      streamClient: client,
      initialExplanation: "partial",
      settled: false,
      dictionarySourceIds: ["free_ecdict", "free_ecdict"],
    });

    expect(harness.hook.data.canSubmit).toBe(false);
    expect(harness.hook.data.maxTurns).toBe(10);
    expect(harness.hook.data.remainingTurns).toBe(10);
    harness.update({ initialExplanation: "final explanation", settled: true });
    expect(harness.hook.data.canSubmit).toBe(true);

    act(() => harness.hook.actions.submit("  What tone does it have?  "));

    expect(turns).toHaveLength(1);
    expect(turns[0].request.initial_explanation).toBe("final explanation");
    expect(turns[0].request.dictionary_source_ids).toEqual(["free_ecdict"]);
    expect(turns[0].request.context.scene.kind).toBe("reading");
    expect(turns[0].request.question).toBe("What tone does it have?");
    expect(harness.hook.data.messages).toHaveLength(2);
    expect(harness.hook.data.status).toBe("streaming");

    act(() => {
      turns[0].handlers.onEvent({ type: "chunk", content: "It is " });
      turns[0].handlers.onEvent({ type: "chunk", content: "neutral." });
      turns[0].handlers.onEvent({ type: "done" });
    });

    expect(harness.hook.data.messages[1]).toMatchObject({
      role: "assistant",
      content: "It is neutral.",
      status: "complete",
    });
    expect(harness.hook.data.status).toBe("idle");
    expect(turns[0].cleanup).toHaveBeenCalledTimes(1);
  });

  it("keeps partial failures, retries without duplicating the user, and sends only completed history", () => {
    const { client, turns } = fakeStreamClient();
    const harness = renderHarness({
      lookupSession: session(),
      streamClient: client,
      initialExplanation: "Initial",
    });

    act(() => harness.hook.actions.submit("First question"));
    act(() => {
      turns[0].handlers.onEvent({ type: "chunk", content: "First answer" });
      turns[0].handlers.onEvent({ type: "done" });
    });
    act(() => harness.hook.actions.submit("Second question"));
    act(() => {
      turns[1].handlers.onEvent({ type: "chunk", content: "Partial" });
      turns[1].handlers.onEvent({
        type: "error",
        code: "upstream_error",
        message: "Try again.",
        retryable: true,
      });
      turns[1].handlers.onEvent({ type: "done" });
    });

    const failedAssistant = harness.hook.data.messages[3];
    expect(failedAssistant).toMatchObject({
      content: "Partial",
      status: "error",
      error: { code: "upstream_error", retryable: true },
    });

    act(() => harness.hook.actions.retry(failedAssistant.id));

    expect(turns).toHaveLength(3);
    expect(harness.hook.data.messages).toHaveLength(4);
    expect(harness.hook.data.messages[2].content).toBe("Second question");
    expect(harness.hook.data.messages[3]).toMatchObject({
      id: failedAssistant.id,
      content: "",
      status: "streaming",
    });
    expect(turns[2].request.history).toEqual([
      { role: "user", content: "First question" },
      { role: "assistant", content: "First answer" },
    ]);
    expect(turns[2].request.question).toBe("Second question");

    act(() => {
      turns[2].handlers.onEvent({ type: "chunk", content: "Retried answer" });
      turns[2].handlers.onEvent({ type: "done" });
    });
    expect(harness.hook.data.messages[3].content).toBe("Retried answer");
  });

  it("allows one in-flight request and honors the configured turn limit", () => {
    const { client, turns } = fakeStreamClient();
    const harness = renderHarness({
      lookupSession: session(),
      streamClient: client,
      maxTurns: 3,
    });

    act(() => {
      harness.hook.actions.submit("Question 1");
      harness.hook.actions.submit("Question 2");
    });
    expect(turns).toHaveLength(1);

    act(() => turns[0].handlers.onEvent({ type: "done" }));
    act(() => harness.hook.actions.submit("Question 1"));
    expect(turns).toHaveLength(1);

    for (let index = 2; index <= 3; index += 1) {
      act(() => harness.hook.actions.submit(`Question ${index}`));
      act(() => turns[index - 1].handlers.onEvent({ type: "done" }));
    }

    expect(turns).toHaveLength(3);
    expect(harness.hook.data.maxTurns).toBe(3);
    expect(harness.hook.data.remainingTurns).toBe(0);
    expect(harness.hook.data.canSubmit).toBe(false);
    expect(harness.hook.data.status).toBe("limit_reached");
    act(() => harness.hook.actions.submit("Question 4"));
    expect(turns).toHaveLength(3);
  });

  it("sends nine completed pairs as history for the tenth question", () => {
    const { client, turns } = fakeStreamClient();
    const harness = renderHarness({
      lookupSession: session(),
      streamClient: client,
    });

    for (let index = 1; index <= 9; index += 1) {
      act(() => harness.hook.actions.submit(`Question ${index}`));
      act(() => {
        turns[index - 1]!.handlers.onEvent({
          type: "chunk",
          content: `Answer ${index}`,
        });
        turns[index - 1]!.handlers.onEvent({ type: "done" });
      });
    }
    act(() => harness.hook.actions.submit("Question 10"));

    const history = turns[9]!.request.history ?? [];
    expect(history).toHaveLength(18);
    expect(history[0]).toEqual({
      role: "user",
      content: "Question 1",
    });
    expect(history.at(-1)).toEqual({
      role: "assistant",
      content: "Answer 9",
    });
  });

  it("clamps invalid client limits to the supported 1-10 range", () => {
    const { client } = fakeStreamClient();
    const harness = renderHarness({
      lookupSession: session(),
      streamClient: client,
      maxTurns: 99,
    });
    expect(harness.hook.data.maxTurns).toBe(10);

    harness.update({ maxTurns: 0 });
    expect(harness.hook.data.maxTurns).toBe(1);
  });

  it("really cancels and ignores stale chunk, error, and done events", () => {
    const { client, turns } = fakeStreamClient();
    const harness = renderHarness({
      lookupSession: session(),
      streamClient: client,
    });

    act(() => harness.hook.actions.submit("Question"));
    const staleHandlers = turns[0].handlers;
    act(() => harness.hook.actions.cancel());

    expect(turns[0].cleanup).toHaveBeenCalledTimes(1);
    expect(harness.hook.data.messages).toEqual([]);
    act(() => {
      staleHandlers.onEvent({ type: "chunk", content: "stale" });
      staleHandlers.onEvent({
        type: "error",
        code: "upstream_error",
        message: "stale",
        retryable: true,
      });
      staleHandlers.onEvent({ type: "done" });
    });
    expect(harness.hook.data.messages).toEqual([]);
  });

  it("cancels and resets on locator switch and unmount", () => {
    const { client, turns } = fakeStreamClient();
    const harness = renderHarness({
      lookupSession: session(),
      streamClient: client,
    });

    act(() => harness.hook.actions.submit("Question"));
    harness.update({ lookupSession: session("Another sentence.", 3) });
    expect(turns[0].cleanup).toHaveBeenCalledTimes(1);
    expect(harness.hook.data.messages).toEqual([]);

    act(() => harness.hook.actions.submit("New question"));
    harness.unmount();
    expect(turns[1].cleanup).toHaveBeenCalledTimes(1);
  });

  it("closes oversized streams with a retryable protocol error", () => {
    const { client, turns } = fakeStreamClient();
    const harness = renderHarness({
      lookupSession: session(),
      streamClient: client,
    });

    act(() => harness.hook.actions.submit("Question"));
    act(() =>
      turns[0].handlers.onEvent({ type: "chunk", content: "x".repeat(12001) }),
    );

    expect(turns[0].cleanup).toHaveBeenCalledTimes(1);
    expect(harness.hook.data.messages[1]).toMatchObject({
      status: "error",
      error: { code: "protocol_error", retryable: true },
    });
  });

  it("disables only the conversation after a non-retryable provider error", () => {
    const { client, turns } = fakeStreamClient();
    const harness = renderHarness({
      lookupSession: session(),
      streamClient: client,
    });

    act(() => harness.hook.actions.submit("Question"));
    act(() => {
      turns[0].handlers.onEvent({
        type: "error",
        code: "provider_unavailable",
        message: "AI unavailable.",
        retryable: false,
      });
      turns[0].handlers.onEvent({ type: "done" });
    });

    expect(harness.hook.data.canSubmit).toBe(false);
    expect(harness.hook.data.status).toBe("error");
    expect(harness.hook.data.messages[1]).toMatchObject({
      status: "error",
      error: {
        code: "provider_unavailable",
        message: "Follow-up explanations aren't available right now.",
        retryable: false,
      },
    });
  });

  it("emits content-free submit, complete, and failure telemetry", () => {
    const { client, turns } = fakeStreamClient();
    const telemetry = vi.fn();
    const harness = renderHarness({
      lookupSession: session(),
      streamClient: client,
      onTelemetry: telemetry,
    });

    act(() => harness.hook.actions.submit("Secret question"));
    act(() => {
      turns[0].handlers.onEvent({ type: "chunk", content: "Secret answer" });
      turns[0].handlers.onEvent({ type: "done" });
    });
    act(() => harness.hook.actions.submit("Another secret"));
    act(() => {
      turns[1].handlers.onTransportError({
        code: "network_error",
        message: "Network error",
        retryable: true,
      });
    });

    expect(telemetry).toHaveBeenCalledTimes(4);
    const json = JSON.stringify(telemetry.mock.calls);
    expect(json).not.toContain("Secret question");
    expect(json).not.toContain("Secret answer");
    expect(json).not.toContain("opaque");
    expect(telemetry.mock.calls[1][0]).toMatchObject({
      name: "contextual_lookup_follow_up_completed",
      responseChars: 13,
    });
    expect(telemetry.mock.calls[3][0]).toMatchObject({
      name: "contextual_lookup_follow_up_failed",
      errorCode: "network_error",
    });
  });
});
