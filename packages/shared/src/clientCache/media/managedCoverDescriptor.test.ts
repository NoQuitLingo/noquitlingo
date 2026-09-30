import { describe, expect, it } from "vitest";
import { createMediaDescriptor } from "./validation";

const path = "/api/content/delivery/cover/42/cover-thumb";

describe("managed cover cache identity", () => {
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
