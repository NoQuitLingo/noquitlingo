import { describe, expect, it } from "vitest";
import { absentFromCompletedScan, pairDictionaryFiles } from "./catalog";
import { validateLocalDictionaryRequest } from "./validation";
const files = (names: string[]) =>
  names.map((relativePath, i) => ({
    fileId: String(i),
    relativePath,
    size: "123",
    identity: String(i),
  }));
describe("device catalog discovery", () => {
  it("pairs nested uppercase and natural multipart archives without unrelated media", () => {
    const results = pairDictionaryFiles(
      files([
        "nested/Book.MDX",
        "nested/Book.10.MDD",
        "nested/Book.2.MDD",
        "nested/Book.1.MDD",
        "nested/Book.MDD",
        "nested/unrelated.mdd",
        "other.mdx",
        "nested/publisher.css",
      ]),
    );
    expect(results[0].mdds.map((f) => f.relativePath)).toEqual([
      "nested/Book.MDD",
      "nested/Book.1.MDD",
      "nested/Book.2.MDD",
      "nested/Book.10.MDD",
    ]);
    expect(results[0].warnings).toContain("incomplete-media");
    expect(results[0].stylesheets).toEqual(["publisher.css"]);
    expect(results[1].warnings).toContain("media-unavailable");
  });
  it("does not guess case collisions or stylesheet ambiguity", () => {
    const result = pairDictionaryFiles(
      files(["a.mdx", "A.MDX", "a.mdd", "theme.css", "other.css"]),
    );
    expect(result[0].mdds).toEqual([]);
    expect(result[0].warnings).toContain("ambiguous-pairing");
    expect(result[0].warnings).toContain("ambiguous-stylesheets");
  });
  it("never infers deletion from an incomplete or limited subtree", () => {
    expect(absentFromCompletedScan("sub/a.mdx", new Set(), new Set([""]))).toBe(
      false,
    );
    expect(
      absentFromCompletedScan("sub/a.mdx", new Set(), new Set(["sub"])),
    ).toBe(true);
    expect(
      absentFromCompletedScan(
        "sub/a.mdx",
        new Set(["sub/a.mdx"]),
        new Set(["sub"]),
      ),
    ).toBe(false);
  });
  it("carries whole standalone-sized Unicode queries within the native byte budget", () => {
    for (const query of ["a".repeat(2000), "😀".repeat(2000)]) {
      const request = {
        operation: "lookup",
        installationId: "x",
        requestId: "x",
        offset: 0,
        query,
      };
      expect(validateLocalDictionaryRequest(request)).toEqual(request);
    }
  });
  it("rejects hostile IPC payloads including paths, unknown fields and unbounded work", () => {
    expect(validateLocalDictionaryRequest({ operation: "catalog" })).toEqual({
      operation: "catalog",
    });
    for (const input of [
      null,
      [],
      { operation: "link", requestId: "ok", root: "/tmp" },
      { operation: "unlink", folderId: "../x" },
      { operation: "enabled", installationId: "x", enabled: 1 },
      {
        operation: "lookup",
        installationId: "x",
        requestId: "x",
        offset: -1,
        query: "US",
      },
      { operation: "order", installationIds: ["x", "x"] },
      {
        operation: "lookup",
        installationId: "x",
        requestId: "x",
        offset: 0,
        query: "x".repeat(8193),
      },
    ])
      expect(() => validateLocalDictionaryRequest(input)).toThrow();
  });
});
