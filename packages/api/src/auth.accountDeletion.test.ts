import { afterEach, expect, it, vi } from "vitest";
import { AuthService, type UserProfile } from "./auth";

const scopeA = JSON.stringify(["https://api.test", "account-a"]);
const scopeB = JSON.stringify(["https://api.test", "account-b"]);
const requestId = "18c279cb-358b-4dc5-9546-751e864466e4";
const receipt = {
  user_id: "17",
  request_id: requestId,
  status: "complete" as const,
};
const user: UserProfile = {
  id: "17",
  email: "a@example.test",
  username: null,
  avatar_url: null,
  role: "user",
  is_active: true,
  created_at: "2026-01-01T00:00:00Z",
};
function setup() {
  const values = new Map<string, string>([
    ["access_token", "access"],
    ["refresh_token", "refresh"],
  ]);
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
  const service = new AuthService(storage);
  service.setBaseUrl("https://api.test");
  service.setSessionScope(scopeA);
  vi.spyOn(service, "getCurrentUser").mockResolvedValue(user);
  const erase = vi.fn(async () => {});
  service.setAccountDeletionHandler(erase, () => requestId);
  return { service, values, storage, erase };
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("reauthenticates a new command and cleans the captured account after an account switch", async () => {
  const { service, storage, erase } = setup();
  const fetch = vi.fn(async () => {
    service.setSessionScope(scopeB);
    return Response.json(receipt);
  });
  vi.stubGlobal("fetch", fetch);
  await expect(service.deleteAccount("password", scopeA)).resolves.toEqual(
    receipt,
  );
  expect(fetch).toHaveBeenCalledWith(
    "https://api.test/api/auth/account-deletion",
    expect.objectContaining({
      headers: expect.anything(),
      method: "POST",
      body: JSON.stringify({
        current_password: "password",
        request_id: requestId,
      }),
    }),
  );
  expect(erase).toHaveBeenCalledWith(scopeA, receipt, storage);
  expect(service.getSessionScope()).toBe(scopeB);
});

it("reuses the original request identity after a lost response and never stores a password", async () => {
  const { service, values, erase } = setup();
  const fetch = vi
    .fn()
    .mockRejectedValueOnce(new TypeError("controlled disconnect"))
    .mockResolvedValueOnce(Response.json(receipt));
  vi.stubGlobal("fetch", fetch);
  await expect(service.deleteAccount("private-password")).rejects.toThrow();
  expect(erase).not.toHaveBeenCalled();
  expect([...values.values()].join(" ")).not.toContain("private-password");
  await expect(service.deleteAccount("private-password")).resolves.toEqual(
    receipt,
  );
  expect(
    fetch.mock.calls.map((call) => JSON.parse(call[1].body).request_id),
  ).toEqual([requestId, requestId]);
});

it("resumes accepted device cleanup after restart without another password or HTTP request", async () => {
  const { service, values, erase } = setup();
  values.set(
    `auth_account_deletion_v1:${encodeURIComponent(scopeA)}`,
    JSON.stringify(receipt),
  );
  service.setSessionScope(null);
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await expect(service.deleteAccount("", scopeA, () => false)).resolves.toEqual(
    receipt,
  );
  expect(fetch).not.toHaveBeenCalled();
  expect(erase).toHaveBeenCalledOnce();
  expect(
    [...values.keys()].some((key) =>
      key.startsWith("auth_account_deletion_v1:"),
    ),
  ).toBe(false);
});

it("does not create a new deletion command after an A-to-B-to-A confirmation retirement", async () => {
  const { service, erase } = setup();
  const current = service.captureLocalAdmissionGuard();
  service.setSessionScope(scopeB);
  service.setSessionScope(scopeA);
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await expect(
    service.deleteAccount("password", scopeA, current),
  ).rejects.toMatchObject({ name: "AuthRuntimeChangedError" });
  expect(fetch).not.toHaveBeenCalled();
  expect(erase).not.toHaveBeenCalled();
});

it("removes an expired revocation-only proof on explicit logout or saved-account removal", async () => {
  const { service, values } = setup();
  const key = `auth_account_revocation_proof_v1:${encodeURIComponent(scopeA)}`;
  values.set(key, "expired-credential");
  await service.forgetCachedSession(scopeA);
  expect(values.has(key)).toBe(false);
});

it("purges only an explicit signed-account deletion outcome, not an ordinary expired login", async () => {
  const { service, values, erase } = setup();
  const proof = `header.${btoa(JSON.stringify({ sub: "17" }))}.signature`;
  values.set("access_token", proof);
  values.set("refresh_token", proof);
  const retainedKey = `auth_retained_access_v1:${encodeURIComponent(scopeA)}`;
  values.set(retainedKey, "retained local binding");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url.endsWith("/account-deletion/status")
        ? Response.json(
            { error: "account.deletion.not.found" },
            { status: 404 },
          )
        : Response.json(
            { error: "auth.authentication_required" },
            { status: 401 },
          ),
    ),
  );
  await expect(service.authFetch("/api/private")).rejects.toMatchObject({
    name: "AuthSessionExpiredError",
  });
  expect(erase).not.toHaveBeenCalled();
  expect(values.get(retainedKey)).toBe("retained local binding");
  expect(service.getTokenClearReason()).toBe("expired");
});

it("uses a deletion-specific denial to retire this account even on another device", async () => {
  const { service, values, erase } = setup();
  const proof = `header.${btoa(JSON.stringify({ sub: "17" }))}.signature`;
  values.set("access_token", proof);
  values.set("refresh_token", proof);
  erase.mockImplementationOnce(async () => {
    await service.clearTokens("revoked");
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url.endsWith("/account-deletion/status")
        ? Response.json(receipt)
        : Response.json({ error: "auth.account.deleted" }, { status: 403 }),
    ),
  );
  await expect(service.authFetch("/api/private")).rejects.toMatchObject({
    name: "AuthSessionExpiredError",
  });
  expect(erase).toHaveBeenCalledWith(scopeA, receipt, expect.anything());
  expect(service.getTokenClearReason()).toBe("revoked");
});
