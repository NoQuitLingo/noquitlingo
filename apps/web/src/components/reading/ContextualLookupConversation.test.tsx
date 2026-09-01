// @vitest-environment jsdom

import React from "react";
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ContextualLookupConversationViewModel } from "@lumoralingo/shared";

import { ToastProvider } from "../ui/Toast";
import { ContextualLookupConversation } from "./ContextualLookupConversation";

describe("ContextualLookupConversation", () => {
  it("routes a streaming assistant answer through the word reveal renderer", () => {
    const conversation: ContextualLookupConversationViewModel = {
      data: {
        messages: [
          {
            id: "assistant-1",
            role: "assistant",
            content: "A fresh answer ",
            status: "streaming",
          },
        ],
        status: "streaming",
        error: null,
        canSubmit: false,
        remainingTurns: 9,
        maxTurns: 10,
      },
      actions: {
        submit: vi.fn(),
        retry: vi.fn(),
        cancel: vi.fn(),
        reset: vi.fn(),
      },
    };

    const { container, unmount } = render(
      <ToastProvider>
        <ContextualLookupConversation conversation={conversation} />
      </ToastProvider>,
    );

    expect(container.textContent).toContain("A fresh answer");
    expect(container.querySelectorAll(".streaming-word-reveal")).toHaveLength(
      1,
    );

    // A streaming answer intentionally keeps scheduling reveal ticks. Unmount it
    // before jsdom teardown so the pending tick cannot outlive this test.
    unmount();
  });
});
