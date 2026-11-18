import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCacheScope } from "../clientCache";
import { createReadingProgressBinding } from "./readingProgressBinding";
import { readReadingProgressOutbox } from "./readingProgressOutbox";
import { createReadingProgressWriter } from "./readingProgressWriter";
const id = "epub:book@u3:1";
const data = new Map<string, string>();
const storage = {
  getItem: (key: string) => data.get(key) ?? null,
  setItem: (key: string, value: string) => {
    data.set(key, value);
  },
  removeItem: (key: string) => {
    data.delete(key);
  },
};
const request = (index: number) => ({
  source_id: id,
  source_type: "epub" as const,
  anchor: { kind: "sentence" as const, index },
});
let current: boolean;
const binding = createReadingProgressBinding(
  createCacheScope("https://reader.test", "a"),
  () => current,
);
const pending = () => readReadingProgressOutbox(storage, binding, "epub", id);
const response = (index: number) => ({ ...request(index), updated_at: null });
beforeEach(() => {
  data.clear();
  current = true;
});
describe("shared account-bound progress writer", () => {
  it("does not send when persistence fails", async () => {
    const send = vi.fn();
    const writer = createReadingProgressWriter({
      storage: {
        ...storage,
        setItem: () => {
          throw new Error("disk unavailable");
        },
      },
      binding,
      send,
    });
    await expect(writer.save(request(2))).rejects.toThrow("disk unavailable");
    expect(send).not.toHaveBeenCalled();
  });
  it("does not acknowledge a response after its runtime has retired", async () => {
    let release!: () => void;
    const send = vi.fn(
      () =>
        new Promise<ReturnType<typeof response>>((done) => {
          release = () => done(response(2));
        }),
    );
    const saving = createReadingProgressWriter({ storage, binding, send }).save(
      request(2),
    );
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    current = false;
    release();
    expect(await saving).toBe(false);
    expect((await pending())?.request.anchor.index).toBe(2);
  });
  it("persists the newer cursor while old HTTP is held and acknowledges exact receipts", async () => {
    let release!: () => void;
    const send = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((done) => {
            release = () => done(response(1));
          }),
      )
      .mockRejectedValueOnce({ status: 503 });
    const writer = createReadingProgressWriter({ storage, binding, send });
    const first = writer.save(request(1));
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    const second = writer.save(request(2));
    const failed = expect(second).rejects.toMatchObject({ status: 503 });
    expect((await pending())?.request.anchor.index).toBe(2);
    expect(send).toHaveBeenCalledTimes(1);
    release();
    await first;
    await failed;
    expect((await pending())?.request.anchor.index).toBe(2);
  });
  it("persists retired cleanup under its old scope without issuing HTTP", async () => {
    current = false;
    const send = vi.fn();
    expect(
      await createReadingProgressWriter({ storage, binding, send }).save(
        request(4),
      ),
    ).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect((await pending())?.request.anchor.index).toBe(4);
  });
  it.each([401, 403, 409, 429])(
    "retains unacknowledged progress after HTTP %s",
    async (status) => {
      const denied = vi.fn();
      const writer = createReadingProgressWriter({
        storage,
        binding,
        send: vi.fn().mockRejectedValue({ status }),
        onPermissionDenied: denied,
      });
      await expect(writer.save(request(3))).rejects.toMatchObject({ status });
      expect((await pending())?.request.anchor.index).toBe(3);
      expect(denied).toHaveBeenCalledTimes(
        status === 401 || status === 403 ? 1 : 0,
      );
    },
  );
  it("does not discard a pending coordinate when the server responds with another canonical unit", async () => {
    const writer = createReadingProgressWriter({
      storage,
      binding,
      send: vi
        .fn()
        .mockResolvedValue({ ...response(1), source_id: "epub:book@u4:1" }),
    });
    await expect(writer.save(request(1))).rejects.toThrow(
      "Progress identity changed",
    );
    expect(await pending()).not.toBeNull();
  });
});
