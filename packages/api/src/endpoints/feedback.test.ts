import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ fetch: vi.fn(), current: true }));
vi.mock("../auth", () => ({
  authFetch: mocks.fetch,
  authService: { captureRuntimeGuard: () => () => mocks.current },
  AuthRuntimeChangedError: class AuthRuntimeChangedError extends Error {},
  apiErrorFromResponse: async (response: Response) =>
    new Error(String(response.status)),
}));
import { feedbackApi } from "./feedback";

beforeEach(() => {
  mocks.current = true;
  mocks.fetch.mockReset();
});
describe("feedback transport", () => {
  it("hides feedback on old servers", async () => {
    mocks.fetch.mockResolvedValue(new Response(null, { status: 404 }));
    expect((await feedbackApi.capability()).enabled).toBe(false);
  });
  it("uses the native transport and preserves the explicit retry identity without a multipart Content-Type", async () => {
    const receipt = {
      received: true,
      id: "11111111-1111-4111-8111-111111111111",
    };
    mocks.fetch.mockImplementation(async () => Response.json(receipt));
    const form = new FormData();
    form.append("message", "Hello");
    const transport = vi.fn();
    await feedbackApi.submit(form, "22222222-2222-4222-8222-222222222222", {
      fetchImplementation: transport,
    });
    const [path, init, adapter] = mocks.fetch.mock.calls[0];
    expect(path).toBe("/api/feedback");
    expect(init.body).toBe(form);
    expect(new Headers(init.headers).get("Idempotency-Key")).toBe(
      "22222222-2222-4222-8222-222222222222",
    );
    expect(new Headers(init.headers).has("Content-Type")).toBe(false);
    expect(adapter).toBe(transport);
  });
  it("does not accept a non-receipt or a response from a retired account runtime", async () => {
    mocks.fetch.mockResolvedValue(
      Response.json({
        received: false,
        id: "11111111-1111-4111-8111-111111111111",
      }),
    );
    await expect(
      feedbackApi.submit(new FormData(), crypto.randomUUID()),
    ).rejects.toThrow("Invalid feedback receipt");
    mocks.fetch.mockResolvedValue(
      Response.json({ received: true, id: "-".repeat(36) }),
    );
    await expect(
      feedbackApi.submit(new FormData(), crypto.randomUUID()),
    ).rejects.toThrow("Invalid feedback receipt");
    mocks.fetch.mockImplementation(async () => {
      mocks.current = false;
      return Response.json({
        received: true,
        id: "11111111-1111-4111-8111-111111111111",
      });
    });
    await expect(
      feedbackApi.submit(new FormData(), crypto.randomUUID()),
    ).rejects.toBeInstanceOf(Error);
  });
});
