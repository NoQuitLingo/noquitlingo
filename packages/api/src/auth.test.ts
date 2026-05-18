import { describe, expect, it, vi } from "vitest";

import { ApiError, AuthService } from "./auth";

const memoryStorage = {
  getItem: vi.fn(() => null),
  setItem: vi.fn(),
  removeItem: vi.fn(),
};

describe("AuthService API errors", () => {
  it("preserves object detail payloads while exposing their message", async () => {
    const service = new AuthService(memoryStorage);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            detail: {
              message: "Local book conversion failed",
              error: "ebook-convert failed: DRMError",
            },
          }),
          {
            status: 422,
            headers: { "Content-Type": "application/json" },
          },
        ),
      ),
    );

    await expect(
      service.get("/api/content/units/epub?item_id=book&include_status=true"),
    )
      .rejects.toMatchObject({
        name: "ApiError",
        status: 422,
        message: "Local book conversion failed",
        details: {
          message: "Local book conversion failed",
          error: "ebook-convert failed: DRMError",
        },
      } satisfies Partial<ApiError>);

    vi.unstubAllGlobals();
  });
});
