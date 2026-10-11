import { describe, expect, it } from "vitest";
import {
  isDictionaryResourceAssigned,
  validateDictionaryResourceAssignments,
} from "./resources";

describe("explicit dictionary resource assignments", () => {
  it("separates discovery, shared assignments and future directory children", () => {
    const a = {
      revision: "a",
      assignments: validateDictionaryResourceAssignments([
        { kind: "file", path: "A.mdd" },
        { kind: "file", path: "A.js" },
        { kind: "directory", path: "shared/fonts" },
      ]),
    };
    const b = {
      revision: "b",
      assignments: validateDictionaryResourceAssignments([
        { kind: "file", path: "B.mdd" },
        { kind: "directory", path: "shared/fonts" },
      ]),
    };
    expect(isDictionaryResourceAssigned(undefined, "A.js")).toBe(false);
    expect(isDictionaryResourceAssigned(a, "A.js")).toBe(true);
    expect(isDictionaryResourceAssigned(b, "A.js")).toBe(false);
    expect(isDictionaryResourceAssigned(a, "B.mdd")).toBe(false);
    for (const grant of [a, b]) {
      expect(
        isDictionaryResourceAssigned(grant, "shared/fonts/future.woff2"),
      ).toBe(true);
      expect(
        isDictionaryResourceAssigned(grant, "shared/fonts-private/key.ini"),
      ).toBe(false);
      expect(isDictionaryResourceAssigned(grant, "common.ini")).toBe(false);
    }
    expect(
      isDictionaryResourceAssigned({ ...a, assignments: [] }, "A.js"),
    ).toBe(false);
  });
  it("only grants the whole discovery folder through explicit directory assignment", () => {
    const grant = {
      revision: "root",
      assignments: validateDictionaryResourceAssignments([
        { kind: "directory", path: "" },
      ]),
    };
    expect(isDictionaryResourceAssigned(grant, "new/asset.dat")).toBe(true);
    expect(isDictionaryResourceAssigned(grant, "../private.txt")).toBe(false);
  });
  it("rejects ambiguous names, duplicate assignments and extra authority fields", () => {
    for (const path of [
      "../A.js",
      "/A.js",
      "a//b",
      "a/./b",
      "a\\b",
      "C:/key",
      "a\u0000b",
      "",
    ]) {
      expect(() =>
        validateDictionaryResourceAssignments([{ kind: "file", path }]),
      ).toThrow("invalid-request");
    }
    for (const value of [
      null,
      [{ kind: "link", path: "A.js" }],
      [{ kind: "file", path: "A.js", recursive: true }],
      Array(257).fill({ kind: "file", path: "a" }),
      [
        { kind: "file", path: "a" },
        { kind: "file", path: "a" },
      ],
    ])
      expect(() => validateDictionaryResourceAssignments(value)).toThrow(
        "invalid-request",
      );
    const list = [
      { kind: "file", path: "B.js" },
      { kind: "directory", path: "A" },
    ];
    expect(validateDictionaryResourceAssignments(list)).toEqual(
      validateDictionaryResourceAssignments([...list].reverse()),
    );
  });
});
