import { describe, expect, it } from "vitest";
import { createMediaDescriptor } from "./validation";

const path = "/api/content/delivery/cover/42/cover-thumb";

describe("cover cache identity", () => {
  it("retains logical identity/version but not asset credential fallbacks", () => {
    const first = createMediaDescriptor(
      `${path}?v=recipe1&token=old&local_profile_id=alice&_auth=1`,
      "http://127.0.0.1:1234",
    );
    const second = createMediaDescriptor(
      `${path}?access_token=new&v=recipe1&local_profile_id=alice`,
      "http://127.0.0.1:4567",
    );
    expect(first).toBe(second);
    expect(first).toContain(path);
    expect(first).toContain("recipe1");
    expect(first).not.toMatch(/old|new|alice|127\.0\.0\.1/);
    expect(first).not.toBe(
      createMediaDescriptor(`${path}?v=recipe2`, "https://backend.test"),
    );
  });

  it.each([
    `${path}?v=recipe1`,
    "/api/content/asset?source_id=local-book:book:0&path=cover-thumb&v=recipe1",
    "/api/content/asset?source_id=comic:book:0&path=cover-thumb&v=recipe1",
  ])(
    "shares a version between foreground and preparation but not variants: %s",
    (uri) => {
      const foreground = createMediaDescriptor(uri, "https://backend.test");
      expect(foreground).not.toBeNull();
      expect(
        createMediaDescriptor(uri, "https://backend.test", "recipe1"),
      ).toBe(foreground);
      expect(
        createMediaDescriptor(
          uri.replace("cover-thumb", "cover-large"),
          "https://backend.test",
          "recipe1",
        ),
      ).not.toBe(foreground);
      expect(
        createMediaDescriptor(uri, "https://backend.test", "recipe2"),
      ).toBeNull();
      expect(
        createMediaDescriptor(`${uri}&v=recipe2`, "https://backend.test"),
      ).toBeNull();
    },
  );

  it("keeps explicit revisions outside versioned backend covers", () => {
    for (const uri of [
      path,
      "/api/content/asset?source_id=local-book:book:0&path=cover-thumb",
      "/api/content/asset?source_id=comic:book:0&path=page.png&v=recipe1",
      "https://images.test/cover?v=recipe1",
    ]) {
      expect(
        createMediaDescriptor(uri, "https://backend.test", "recipe1"),
      ).not.toBe(createMediaDescriptor(uri, "https://backend.test", "recipe2"));
    }
  });

  it("does not bless edge capabilities or lookalike external URLs as cache identity", () => {
    for (const uri of [
      "https://edge.test/v1/read?capability=secret&token=secret",
      `https://foreign.test${path}?token=secret`,
      `${path}/extra?token=secret`,
      `${path}?X-Amz-Signature=secret`,
    ]) {
      expect(createMediaDescriptor(uri, "https://backend.test")).toBeNull();
    }
  });
});
