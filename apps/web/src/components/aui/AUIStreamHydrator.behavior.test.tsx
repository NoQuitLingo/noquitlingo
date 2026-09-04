import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const transportMocks = vi.hoisted(() => ({
  config: null as null | {
    onError?: (error: string) => void;
    onMessage?: (event: unknown) => void;
  },
  connect: vi.fn(),
  disconnect: vi.fn(),
}));

vi.mock("../../hooks/useAUITransport", () => ({
  useAUITransport: (config: typeof transportMocks.config) => {
    transportMocks.config = config;
    return {
      connect: transportMocks.connect,
      disconnect: transportMocks.disconnect,
      send: vi.fn(),
      isConnected: false,
    };
  },
}));

import AUIStreamHydrator from "./AUIStreamHydrator";

describe("AUIStreamHydrator recovery", () => {
  beforeEach(() => {
    transportMocks.config = null;
    transportMocks.connect.mockReset();
    transportMocks.disconnect.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("replaces transport details with safe copy and reconnects on retry", async () => {
    const user = userEvent.setup();
    const onError = vi.fn();
    render(<AUIStreamHydrator streamUrl="lesson" onError={onError} />);

    act(() => {
      transportMocks.config?.onError?.(
        "wss://private.example/live?token=secret failed",
      );
    });

    expect(screen.getByRole("alert")).toHaveTextContent("Live update paused");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We couldn't continue this live update. Try again.",
    );
    expect(screen.queryByText(/private\.example|token=secret/i)).toBeNull();
    expect(onError).toHaveBeenCalledWith(
      "We couldn't continue this live update. Try again.",
    );

    transportMocks.connect.mockClear();
    transportMocks.disconnect.mockClear();
    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(transportMocks.disconnect).toHaveBeenCalledOnce();
    expect(transportMocks.connect).toHaveBeenCalledOnce();
  });

  it("does not render a raw server stream error", () => {
    render(<AUIStreamHydrator streamUrl="lesson" />);

    act(() => {
      transportMocks.config?.onMessage?.({
        type: "aui_error",
        message: "ENOENT C:\\private\\lesson.json token=secret",
      });
    });

    expect(screen.getByRole("alert")).toHaveTextContent(
      "We couldn't continue this live update. Try again.",
    );
    expect(screen.queryByText(/ENOENT|private|token=secret/i)).toBeNull();
  });
});
