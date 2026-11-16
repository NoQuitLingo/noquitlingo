import { describe, expect, it } from "vitest";

import { getLoginReturnPath, isAddAccountLoginMode } from "./loginRouteMode";

describe("loginRouteMode", () => {
  it("returns true for explicit add-account mode", () => {
    expect(isAddAccountLoginMode("?mode=add-account")).toBe(true);
  });

  it("returns true for addAccount flag", () => {
    expect(isAddAccountLoginMode("?addAccount=1")).toBe(true);
    expect(isAddAccountLoginMode("?addAccount=true")).toBe(true);
  });

  it("returns false for regular login mode", () => {
    expect(isAddAccountLoginMode("")).toBe(false);
    expect(isAddAccountLoginMode("?mode=login")).toBe(false);
    expect(isAddAccountLoginMode("?addAccount=0")).toBe(false);
    expect(getLoginReturnPath("/reading/book?chapter=2#sentence-3")).toBe(
      "/reading/book?chapter=2#sentence-3",
    );
    for (const invalid of [
      undefined,
      "https://example.test",
      "//example.test",
      "/\\\\example.test",
      "/login?mode=reauthenticate",
      "/register",
    ]) {
      expect(getLoginReturnPath(invalid)).toBe("/nav");
    }
  });
});
