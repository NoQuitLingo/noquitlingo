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
      messageDescriptor: {
        id: "auth:login.errors.credentialsIncorrect",
      },
      reviewOptions: false,
    });
  });

  it("classifies a safe 401 API error without reading raw server copy", () => {
    const error = Object.assign(new Error("Sign-in is required."), {
      status: 401,
      code: "auth.authentication_required",
    });

    expect(getSignInErrorFeedback(error)).toEqual({
      kind: "credentials",
      messageDescriptor: {
        id: "auth:login.errors.credentialsIncorrect",
      },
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
      messageDescriptor: { id: "auth:login.errors.connection" },
      reviewOptions: true,
    });
  });
});
