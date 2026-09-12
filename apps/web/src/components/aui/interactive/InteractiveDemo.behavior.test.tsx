import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AUIProvider } from "../AUIContext";
import InteractiveDemo from "./InteractiveDemo";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("../../../api/auth", () => ({ authFetch: request }));

afterEach(() => vi.restoreAllMocks());

describe("interactive input events", () => {
  it.each([true, false])(
    "submits the current session only on click (WebSocket accepted: %s)",
    async (accepted) => {
      request
        .mockReset()
        .mockResolvedValue(new Response(null, { status: 204 }));
      const send = vi.fn(() => accepted);
      const view = (sessionId: string) => (
        <AUIProvider
          value={{ transport: "websocket", isConnected: true, send }}
        >
          <InteractiveDemo
            status="waiting_input"
            sessionId={sessionId}
            options={[{ action: "confirm", label: "Confirm" }]}
          />
        </AUIProvider>
      );
      const { rerender } = render(view("old-session"));
      rerender(view("current-session"));
      expect(send).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();

      vi.spyOn(Date, "now").mockReturnValue(12345);
      fireEvent.click(screen.getByRole("button", { name: /confirm/i }));
      expect(send).toHaveBeenCalledExactlyOnceWith({
        type: "input",
        session_id: "current-session",
        action: "confirm",
        payload: { timestamp: 12345 },
      });
      if (accepted) {
        expect(request).not.toHaveBeenCalled();
      } else {
        await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
        expect(request.mock.calls[0][0]).toBe("/api/aui/input");
        expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({
          session_id: "current-session",
          action: "confirm",
          payload: { timestamp: 12345 },
        });
      }
      await waitFor(() =>
        expect(screen.getByRole("button", { name: /confirm/i })).toBeEnabled(),
      );
    },
  );
});
