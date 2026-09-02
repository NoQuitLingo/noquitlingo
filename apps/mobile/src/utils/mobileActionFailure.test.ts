import { afterEach, describe, expect, it, vi } from "vitest";

import { getMobileActionFailureFeedback } from "./mobileActionFailure";

const fallback = {
  title: "Update failed",
  message: "Could not save the change.",
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("getMobileActionFailureFeedback", () => {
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
      failure: new Error("Network request failed"),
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
      expect(getMobileActionFailureFeedback(failure, fallback)).toEqual(
        expected,
      );
    },
  );

  it("uses domain fallback copy instead of exposing a raw implementation error", () => {
    const feedback = getMobileActionFailureFeedback(
      new Error("Unsupported FormDataPart implementation"),
      fallback,
    );

    expect(feedback).toEqual(fallback);
    expect(feedback.message).not.toContain("FormDataPart");
  });

  it("logs bounded diagnostics when the caller supplies an operation", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const failure = Object.assign(
      new Error("ENOENT /private/path https://secret.test"),
      { status: 500 },
    );

    getMobileActionFailureFeedback(failure, fallback, {
      operation: "settings.wordbook.refresh",
    });

    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("secret.test");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("private/path");
  });
});
