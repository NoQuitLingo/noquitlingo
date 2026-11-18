import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { utf8ByteLength } from "./identity";

describe("UTF-8 byte budgets", () => {
  it.each([
    "",
    "ASCII\0\n\r\t\x7f",
    "\u0080\u07ff\u0800\uffff",
    "English café ’ 日本語 🦊",
    "\ud800",
    "\udfff",
    "\ud800x\udfff",
    "\ud800\ud800\udc00\udfff",
    "\udbff\udfff\ud800\udc00",
  ])("matches encoded bytes for %j", (value) => {
    expect(utf8ByteLength(value)).toBe(Buffer.byteLength(value, "utf8"));
  });

  it("keeps exact byte counts for large saved ASCII and multilingual JSON", () => {
    for (const text of ["saved data", "中文 café 🦊\ud800"]) {
      const value = JSON.stringify({ text: text.repeat(20_000) });
      expect(utf8ByteLength(value)).toBe(Buffer.byteLength(value, "utf8"));
    }
  });
});
