// @vitest-environment jsdom

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const authMocks = vi.hoisted(() => ({
  authFetch: vi.fn(),
}));

const desktopRuntimeMocks = vi.hoisted(() => ({
  runtime: {
    isDesktop: true,
    desktopRuntimeMode: "local-only" as const,
  },
}));

vi.mock("../../api/auth", () => authMocks);

vi.mock("../../context/DesktopRuntimeContext", () => ({
  useOptionalDesktopRuntime: () => desktopRuntimeMocks.runtime,
}));

vi.mock("../../context/GlobalContext", () => ({
  useGlobalState: () => ({
    state: {
      settings: {
        learningLanguage: "en",
        explanationLocale: "en-US",
      },
    },
  }),
}));

import SentenceInspector from "./SentenceInspector";

describe("SentenceInspector Local-Only behavior", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    desktopRuntimeMocks.runtime.isDesktop = true;
    desktopRuntimeMocks.runtime.desktopRuntimeMode = "local-only";
  });

  it("reports inspector opening and semantic stage changes", async () => {
    authMocks.authFetch.mockResolvedValue(
      new Response(
        'data: {"type":"chunk","content":"Explained."}\n\ndata: {"type":"done"}\n\n',
        {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        },
      ),
    );
    const onAssistanceRequested = vi.fn();

    render(
      <SentenceInspector
        isOpen
        sentence="This sentence needs more explanation."
        unclearInfo={{ unclear_choice: "meaning" }}
        onClose={vi.fn()}
        onAssistanceRequested={onAssistanceRequested}
      />,
    );

    expect(onAssistanceRequested).toHaveBeenNthCalledWith(
      1,
      1,
      "inspector_opened",
    );
    fireEvent.click(screen.getByText(/Still Unclear\? Go Deeper/i));
    expect(onAssistanceRequested).toHaveBeenNthCalledWith(2, 2, "go_deeper");
    fireEvent.click(screen.getByText("Stage 3"));
    expect(onAssistanceRequested).toHaveBeenNthCalledWith(
      3,
      3,
      "stage_selected",
    );
  });

  it("calls the active backend simplify API in Local-Only mode", async () => {
    authMocks.authFetch.mockImplementation(() =>
      Promise.resolve(
        new Response(
          'data: {"type":"chunk","content":"Explained."}\n\ndata: {"type":"done"}\n\n',
          {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          },
        ),
      ),
    );

    render(
      <SentenceInspector
        isOpen
        sentence="This sentence needs more explanation."
        contentLanguage="en-GB"
        unclearInfo={{ unclear_choice: "meaning" }}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText(/Explained/i)).toBeTruthy();
    });

    expect(authMocks.authFetch).toHaveBeenCalledWith(
      "/api/sentence-study/simplify",
      expect.objectContaining({ method: "POST" }),
    );
    expect(JSON.parse(authMocks.authFetch.mock.calls[0][1].body)).toMatchObject(
      {
        learning_language: "en",
        content_language: "en-GB",
        explanation_locale: "en-US",
      },
    );
  });

  it("resets the explanation cache when the sentence changes", async () => {
    authMocks.authFetch.mockImplementation(
      (_url: string, options?: RequestInit) => {
        const sentence = JSON.parse(String(options?.body)).sentence as string;
        const explanation = `Explanation for ${sentence}`;
        return Promise.resolve(
          new Response(
            `data: {"type":"chunk","content":${JSON.stringify(explanation)}}\n\ndata: {"type":"done"}\n\n`,
            {
              status: 200,
              headers: { "Content-Type": "text/event-stream" },
            },
          ),
        );
      },
    );

    const props = {
      isOpen: true,
      unclearInfo: { unclear_choice: "meaning" },
      onClose: vi.fn(),
    } as const;
    const { rerender } = render(
      <SentenceInspector {...props} sentence="First sentence." />,
    );
    await waitFor(() =>
      expect(screen.getByText("Explanation for First sentence.")).toBeTruthy(),
    );

    rerender(<SentenceInspector {...props} sentence="Second sentence." />);

    await waitFor(() =>
      expect(screen.getByText("Explanation for Second sentence.")).toBeTruthy(),
    );
    expect(authMocks.authFetch).toHaveBeenCalledTimes(2);
  });

  it("keeps one request alive while accumulating split stream chunks", async () => {
    let streamController!: ReadableStreamDefaultController<Uint8Array>;
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
      },
    });
    authMocks.authFetch.mockResolvedValue(
      new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    );

    render(
      <SentenceInspector
        isOpen
        sentence="Stream this explanation."
        unclearInfo={{ unclear_choice: "meaning" }}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => expect(authMocks.authFetch).toHaveBeenCalledOnce());
    await act(async () => {
      streamController.enqueue(
        encoder.encode('data: {"type":"chunk","content":"First "}\n\n'),
      );
    });
    await waitFor(() => expect(screen.getByText(/First/)).toBeTruthy());
    expect(authMocks.authFetch).toHaveBeenCalledOnce();

    await act(async () => {
      streamController.enqueue(encoder.encode('data: {"type":"chunk","cont'));
      streamController.enqueue(
        encoder.encode('ent":"second."}\n\ndata: {"type":"done"}\n\n'),
      );
      streamController.close();
    });

    await waitFor(() =>
      expect(screen.getByText(/First second\./)).toBeTruthy(),
    );
    expect(authMocks.authFetch).toHaveBeenCalledOnce();
  });
});
