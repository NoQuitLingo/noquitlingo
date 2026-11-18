import { afterEach, expect, it, vi } from "vitest";
import { AuthService } from "./auth";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}
function fixture() {
  const expiry = Date.now() + 3_600_000;
  const values = new Map([
    ["access_token", "stored-access"],
    ["token_expiry", String(expiry)],
  ]);
  const storage = {
    getItem: (key: string): string | null | Promise<string | null> => {
      if (key === "refresh_token")
        throw new Error("Refresh credential forbidden");
      return values.get(key) ?? null;
    },
    setItem: (key: string, value: string): void | Promise<void> => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
  return { values, storage, service: new AuthService(storage), expiry };
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("projects only the stored access credential and finite live expiry without HTTP", async () => {
  const { service, values, expiry } = fixture();
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  expect(await service.getStoredAccessTokenProjection()).toEqual({
    accessToken: "stored-access",
    expiresAt: expiry,
  });
  values.set("token_expiry", String(Date.now() + 30_000));
  expect(await service.getStoredAccessTokenProjection()).toBeNull();
  values.set("token_expiry", "not-an-expiry");
  expect(await service.getStoredAccessTokenProjection()).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it("does not republish a held credential read after account/runtime ABA", async () => {
  const { service, storage } = fixture();
  const token = deferred<string | null>();
  const read = storage.getItem;
  storage.getItem = (key) =>
    key === "access_token" ? token.promise : read(key);
  service.setSessionScope("account-a");
  const projection = service.getStoredAccessTokenProjection();
  service.setSessionScope("account-b");
  service.setSessionScope("account-a");
  token.resolve("stored-access");
  expect(await projection).toBeNull();
});

it("withholds a rotating token/expiry pair and notifies only after it becomes projectable", async () => {
  vi.spyOn(Date, "now").mockReturnValue(42_000_000);
  const { service, storage, values } = fixture();
  const entered = deferred<void>(),
    saved = deferred<void>();
  storage.setItem = async (key, value) => {
    if (key === "token_expiry") {
      entered.resolve();
      await saved.promise;
    }
    values.set(key, value);
  };
  let notified: Promise<unknown> | undefined;
  service.subscribeAccessToken(() => {
    notified = service.getStoredAccessTokenProjection();
  });
  const writing = service.setAccessToken("renewed-access", 7200);
  await entered.promise;
  expect(await service.getStoredAccessTokenProjection()).toBeNull();
  saved.resolve();
  await writing;
  expect(await notified).toEqual({
    accessToken: "renewed-access",
    expiresAt: 42_000_000 + 7_200_000,
  });
});
