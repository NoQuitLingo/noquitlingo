import { expect, it } from "vitest";
import { File, Paths } from "expo-file-system";

it("allows native imports without claiming any file operation succeeded", () => {
  const file = new File(Paths.cache, "unavailable.dat");
  expect(file.uri).toBe("file:///test-cache/unavailable.dat");
  expect(() => file.open()).toThrow(
    "Native file adapter unavailable in this test",
  );
  expect(() => file.create()).toThrow(
    "Native file adapter unavailable in this test",
  );
});
