import { describe, expect, it } from "vitest";

describe("web Vitest localStorage setup", () => {
  it("provides a complete localStorage implementation in node tests", () => {
    expect(typeof globalThis.localStorage?.getItem).toBe("function");
    expect(typeof globalThis.localStorage?.setItem).toBe("function");
    expect(typeof globalThis.localStorage?.removeItem).toBe("function");
    expect(typeof globalThis.localStorage?.clear).toBe("function");
  });
});
