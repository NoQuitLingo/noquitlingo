import { afterEach, describe, expect, it, vi } from "vitest";

import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "./actionFailureReporting";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("web action failure reporting", () => {
  it("shows stable product copy while logging bounded diagnostics", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failure = Object.assign(
      new Error("Request failed for https://name:token@secret.test/private"),
      { status: 500, details: { request_id: "request-123" } },
    );

    const feedback = resolveWebActionFailure(
      failure,
      {
        title: "Playlist not updated",
        message: "We couldn't add this episode. Your playlist was not changed.",
      },
      { operation: "podcast.playlist.add" },
    );

    expect(feedback).toEqual({
      title: "Service unavailable",
      message: "The service couldn't complete this action. Try again later.",
      titleDescriptor: { id: "errors:service.title" },
      messageDescriptor: { id: "errors:service.message" },
      category: "service",
      supportCode: "request-123",
    });
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret.test");
  });

  it("does not report user cancellation as a failure", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const failure = new Error("cancelled");
    failure.name = "AbortError";

    expect(
      reportWebActionFailure(failure, {
        operation: "reading.load",
        severity: "warning",
      }),
    ).toMatchObject({ category: "cancelled" });
    expect(log).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
});
