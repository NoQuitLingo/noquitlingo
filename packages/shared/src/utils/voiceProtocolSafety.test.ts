import { describe, expect, it } from "vitest";

import {
  getSafeVoiceErrorCode,
  getSafeVoiceProtocolId,
} from "./voiceProtocolSafety";

describe("voice protocol safety", () => {
  it("retains only stable voice error codes", () => {
    expect(getSafeVoiceErrorCode("provider_timeout")).toBe("provider_timeout");
    expect(getSafeVoiceErrorCode("secret-access-token")).toBe("internal_error");
    expect(getSafeVoiceErrorCode("https://private.test?token=secret")).toBe(
      "internal_error",
    );
  });

  it("retains bounded protocol identifiers and rejects transport details", () => {
    expect(getSafeVoiceProtocolId("session_1.example-profile")).toBe(
      "session_1.example-profile",
    );
    expect(getSafeVoiceProtocolId("C:/private/session.txt")).toBeNull();
    expect(
      getSafeVoiceProtocolId("https://private.test?token=secret"),
    ).toBeNull();
    expect(getSafeVoiceProtocolId("x".repeat(129))).toBeNull();
  });
});
