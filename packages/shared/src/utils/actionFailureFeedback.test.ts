import { describe, expect, it, vi } from "vitest";

import {
  getActionFailureDiagnostics,
  getActionFailureFeedback,
  reportSharedActionFailure,
} from "./actionFailureFeedback";

const fallback = {
  title: "Update not saved",
  message: "We couldn't save this change. Your previous setting is unchanged.",
};

describe("getActionFailureFeedback", () => {
  it.each([
    {
      failure: { status: 401 },
      expected: {
        title: "Sign-in required",
        message:
          "Your session has expired. Sign in again, then retry this action.",
      },
    },
    {
      failure: new Error("Network request failed for https://secret.test"),
      expected: {
        title: "Connection problem",
        message: "Check your connection and try again.",
      },
    },
    {
      failure: { status: 429 },
      expected: {
        title: "Please wait",
        message: "The service is busy. Wait a moment, then try again.",
      },
    },
    {
      failure: { status: 503 },
      expected: {
        title: "Service unavailable",
        message: "The service could not complete this action. Try again later.",
      },
    },
  ])(
    "maps transport failures to stable product copy",
    ({ failure, expected }) => {
      expect(getActionFailureFeedback(failure, fallback)).toEqual(expected);
    },
  );

  it("uses the domain fallback instead of exposing an unknown implementation error", () => {
    const feedback = getActionFailureFeedback(
      new Error(
        "ENOENT: C:\\Users\\reader\\private\\feed.xml https://secret.test/token",
      ),
      fallback,
    );

    expect(feedback).toEqual(fallback);
    expect(feedback.message).not.toContain("ENOENT");
    expect(feedback.message).not.toContain("secret.test");
  });

  it("keeps a sanitized support code separate from the product message", () => {
    expect(
      getActionFailureFeedback(
        {
          status: 500,
          details: { request_id: "request-123" },
        },
        fallback,
      ),
    ).toEqual({
      title: "Service unavailable",
      message: "The service could not complete this action. Try again later.",
      supportCode: "request-123",
    });
  });

  it("creates useful diagnostics without logging raw messages or private context", () => {
    const failure = Object.assign(
      new Error(
        "ENOENT: C:\\Users\\reader\\private\\feed.xml https://name:token@secret.test",
      ),
      {
        status: 502,
        details: {
          code: "podcast_upstream_failed",
          request_id: "request-456",
        },
      },
    );

    const diagnostics = getActionFailureDiagnostics(failure, {
      operation: "podcast.import report",
    });

    expect(diagnostics).toEqual({
      event: "client.action_failure",
      operation: "podcast.import_report",
      severity: "error",
      category: "service",
      status: 502,
      code: "podcast_upstream_failed",
      errorName: "Error",
      supportCode: "request-456",
    });
    expect(JSON.stringify(diagnostics)).not.toContain("secret.test");
    expect(JSON.stringify(diagnostics)).not.toContain("Users");
  });

  it("drops provider-controlled names and message-shaped codes", () => {
    const failure = Object.assign(new Error("private"), {
      name: "SecretTokenError123",
      code: "https://private.test?token=secret",
    });

    const diagnostics = getActionFailureDiagnostics(failure, {
      operation: "voice.session.connect",
    });

    expect(diagnostics).not.toHaveProperty("code");
    expect(diagnostics).not.toHaveProperty("errorName");
    expect(JSON.stringify(diagnostics)).not.toContain("secret");
  });

  it("classifies cancelled work so platform reporters can skip it", () => {
    const failure = new Error("cancelled");
    failure.name = "AbortError";

    expect(
      getActionFailureDiagnostics(failure, {
        operation: "reading.load",
        severity: "warning",
      }),
    ).toMatchObject({
      operation: "reading.load",
      severity: "warning",
      category: "cancelled",
    });
  });

  it("reports only bounded diagnostics from cross-platform hooks", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failure = Object.assign(
      new Error("https://private.test?token=secret C:\\private\\audio.wav"),
      { status: 503, code: "provider_timeout" },
    );

    reportSharedActionFailure(failure, {
      operation: "voice.session.connect",
      severity: "warning",
    });

    expect(warn).toHaveBeenCalledWith(
      "[client.action_failure]",
      expect.objectContaining({
        operation: "voice.session.connect",
        category: "service",
        code: "provider_timeout",
      }),
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain("private.test");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("audio.wav");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("secret");
    warn.mockRestore();
  });

  it("does not report cancellation as an operational failure", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failure = new Error("cancelled");
    failure.name = "AbortError";

    reportSharedActionFailure(failure, { operation: "voice.session.connect" });

    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
