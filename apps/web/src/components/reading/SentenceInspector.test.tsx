// @vitest-environment jsdom

import { render, screen, waitFor } from "@testing-library/react";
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

import SentenceInspector from "./SentenceInspector";

describe("SentenceInspector Local-Only behavior", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    desktopRuntimeMocks.runtime.isDesktop = true;
    desktopRuntimeMocks.runtime.desktopRuntimeMode = "local-only";
  });

  it("calls the active backend simplify API in Local-Only mode", async () => {
    authMocks.authFetch.mockImplementation(() => Promise.resolve(
      new Response('data: {"type":"chunk","content":"Explained."}\n\ndata: {"type":"done"}\n\n', {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    ));

    render(
      <SentenceInspector
        isOpen
        sentence="This sentence needs more explanation."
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
  });
});
