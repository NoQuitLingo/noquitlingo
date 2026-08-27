import { describe, expect, it } from "vitest";

import { getSignInErrorFeedback } from "./signInError";

describe("getSignInErrorFeedback", () => {
  it.each([
    "Invalid credentials",
    "invalid email or password",
    "Incorrect credentials",
    "Unauthorized",
  ])("returns credential-safe feedback for %s", (message) => {
    expect(getSignInErrorFeedback(new Error(message))).toEqual({
      kind: "credentials",
      message: "Email or password is incorrect.",
      reviewOptions: false,
    });
  });

  it.each([
    new Error("Network request failed"),
    new Error("Internal provider detail"),
    "request failed",
    null,
  ])("returns recoverable connection feedback for %s", (error) => {
    expect(getSignInErrorFeedback(error)).toEqual({
      kind: "connection",
      message: "Unable to sign in. Check your connection and try again.",
      reviewOptions: true,
    });
  });
});
