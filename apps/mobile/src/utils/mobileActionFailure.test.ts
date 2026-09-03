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
      category: "authentication",
      titleId: "errors:authentication.title",
      messageId: "errors:authentication.message",
    },
    {
      failure: new Error("Network request failed"),
      category: "connection",
      titleId: "errors:connection.title",
      messageId: "errors:connection.message",
    },
    {
      failure: { status: 429 },
      category: "rate_limited",
      titleId: "errors:rateLimited.title",
      messageId: "errors:rateLimited.message",
    },
    {
      failure: { status: 503 },
      category: "service",
      titleId: "errors:service.title",
      messageId: "errors:service.message",
    },
  ] as const)(
    "maps transport failures to locale-neutral descriptors before bootstrap",
    ({ failure, category, titleId, messageId }) => {
      expect(getMobileActionFailureFeedback(failure, fallback)).toMatchObject({
        title: "",
        message: "",
        category,
        titleDescriptor: { id: titleId },
        messageDescriptor: { id: messageId },
      });
    },
  );

  it("uses domain fallback copy instead of exposing a raw implementation error", () => {
    const feedback = getMobileActionFailureFeedback(
      new Error("Unsupported FormDataPart implementation"),
      fallback,
    );

    expect(feedback).toMatchObject(fallback);
    expect(feedback.category).toBe("unknown");
    expect(feedback.titleDescriptor.id).toBe("errors:generic.title");
    expect(feedback.messageDescriptor.id).toBe("errors:generic.message");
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
