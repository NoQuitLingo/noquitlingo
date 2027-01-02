import { describe, expect, it, vi } from "vitest";
import { createI18nRuntime } from "@noquitlingo/i18n";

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
    [
      429,
      "content.upload.monthly.limit",
      "sources:uploads.errors.monthlyLimit",
    ],
    [403, "content.upload.disabled", "sources:uploads.errors.typeDisabled"],
    [503, "content.upload.disabled", "errors:service.message"],
  ])(
    "distinguishes upload restrictions from transient failures (%s)",
    (status, code, id) => {
      expect(
        getActionFailureFeedback({ status, code }).messageDescriptor.id,
      ).toBe(id);
    },
  );

  it.each([
    ["usage.rate_limited", "errors:usage.rateLimited"],
    ["usage.concurrency_limited", "errors:usage.concurrencyLimited"],
    ["usage.quota_exhausted", "errors:usage.quotaExhausted"],
    ["usage.temporarily_unavailable", "errors:usage.temporarilyUnavailable"],
    ["usage.operation_conflict", "errors:usage.operationConflict"],
    [
      "usage.email_verification_required",
      "errors:usage.emailVerificationRequired",
    ],
  ])(
    "presents %s consistently for HTTP, SSE and voice failures",
    (code, id) => {
      for (const status of [undefined, 403, 429, 503]) {
        const feedback = getActionFailureFeedback(
          {
            code,
            status,
            message: "private upstream credential",
            params: { endpoint: "https://private.test" },
          },
          fallback,
        );
        expect(feedback.messageDescriptor).toEqual({ id });
        expect(JSON.stringify(feedback)).not.toContain("private");
      }
    },
  );

  it("formats a known quota reset in the current locale and discards invalid reset values", async () => {
    const reset = "2026-11-01T00:00:00Z";
    const feedback = getActionFailureFeedback(
      { code: "usage.quota_exhausted", params: { reset_at: reset } },
      fallback,
    );
    expect(feedback.messageDescriptor).toEqual({
      id: "errors:usage.quotaResets",
      values: { resetAt: new Date(reset) },
    });
    const runtime = await createI18nRuntime({ locale: "zh-CN" });
    const presented = runtime.formatMessage(feedback.messageDescriptor);
    expect(presented).toContain("2026");
    expect(presented).not.toContain("{{");
    expect(presented).not.toContain("Invalid");
    expect(presented).toContain("重置");
    expect(presented).not.toContain("账户页");
    const generic = runtime.formatMessage(
      getActionFailureFeedback({ code: "usage.quota_exhausted" })
        .messageDescriptor,
    );
    expect(generic).toContain("额度不足");
    expect(generic).not.toMatch(/今日|本月|账户页/);
    expect(
      getActionFailureFeedback(
        { code: "usage.quota_exhausted", params: { reset_at: "private" } },
        fallback,
      ).messageDescriptor.id,
    ).toBe("errors:usage.quotaExhausted");
  });
  it.each([
    {
      failure: { status: 401 },
      category: "authentication",
      titleId: "errors:authentication.title",
      messageId: "errors:authentication.message",
    },
    {
      failure: new Error("Network request failed for https://secret.test"),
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
    "maps transport failures to locale-neutral descriptors",
    ({ failure, category, titleId, messageId }) => {
      expect(getActionFailureFeedback(failure, fallback)).toMatchObject({
        title: "",
        message: "",
        category,
        titleDescriptor: { id: titleId },
        messageDescriptor: { id: messageId },
      });
    },
  );

  it("uses the domain fallback instead of exposing an unknown implementation error", () => {
    const feedback = getActionFailureFeedback(
      new Error(
        "ENOENT: C:\\Users\\reader\\private\\feed.xml https://secret.test/token",
      ),
      fallback,
    );

    expect(feedback).toMatchObject({ ...fallback, category: "unknown" });
    expect(feedback.titleDescriptor).toEqual({ id: "errors:generic.title" });
    expect(feedback.messageDescriptor).toEqual({
      id: "errors:generic.message",
    });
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
    ).toMatchObject({
      title: "",
      message: "",
      category: "service",
      titleDescriptor: { id: "errors:service.title" },
      messageDescriptor: { id: "errors:service.message" },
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
