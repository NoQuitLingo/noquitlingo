import { afterEach, describe, expect, it, vi } from "vitest";
import {
  authService,
  AuthRuntimeChangedError,
  getSocialSignInOptions,
} from "@noquitlingo/api";
import { createDesktopBackendTransport } from "./desktopBackend";

const renderer = "https://desktop.test";
const saved = "https://saved.test/learn";
const candidate = "https://candidate.test";
function setup() {
  vi.stubGlobal("location", new URL(renderer));
  const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ registration_allowed: false, providers: ["apple"] }),
  );
  vi.stubGlobal("fetch", fetch);
  const bind = vi.fn(async (slot: string, base: string | null) =>
    base ? `noquitlingo-api://${slot}` : null,
  );
  const transport = createDesktopBackendTransport(bind);
  authService.setBackendFetch(transport.fetch);
  transport.select(saved, false);
  return { bind, fetch, select: transport.select };
}

afterEach(() => {
  authService.setBackendFetch(null);
  vi.unstubAllGlobals();
});

describe("Desktop backend routing", () => {
  it("previews a different sign-in server without moving authenticated requests off the saved deployment", async () => {
    const { bind, fetch } = setup();
    await authService.checkRegistrationStatus({ origin: candidate });
    const result = await getSocialSignInOptions(candidate, "desktop");
    expect(result.providers).toEqual(["apple"]);
    const headers = { Authorization: "Bearer fixture" };
    await authService.fetchBackend(`${saved}/api/auth/me`, { headers });
    expect(bind.mock.calls).toEqual([
      ["active", saved],
      ["sign-in", candidate],
    ]);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "noquitlingo-api://sign-in/api/auth/registration-status",
      "noquitlingo-api://sign-in/api/auth/social/providers?channel=desktop",
      "noquitlingo-api://active/api/auth/me",
    ]);
    expect(fetch.mock.calls[2][1]).toMatchObject({
      headers,
      credentials: "omit",
      redirect: "error",
    });
    await expect(
      authService.fetchBackend(`${candidate}/api/auth/me`, { headers }),
    ).rejects.toBeInstanceOf(AuthRuntimeChangedError);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("rejects pending sends across A → B → A, another account on A, and runtime retirement", async () => {
    const { select, fetch } = setup();
    const send = () =>
      expect(
        authService.fetchBackend(`${saved}/api/auth/me`, {}),
      ).rejects.toBeInstanceOf(AuthRuntimeChangedError);
    const switched = send();
    select(candidate, true);
    select(saved, true);
    await switched;
    const replaced = send();
    select(saved, true);
    await replaced;
    const retired = send();
    authService.invalidateRuntime();
    await retired;
    expect(fetch).not.toHaveBeenCalled();
  });

  it("fails closed on IPC failure and leaves Local-Only and same-origin requests on the original transport", async () => {
    const { bind, fetch, select } = setup();
    bind.mockRejectedValueOnce(new Error("unavailable"));
    select(candidate, true);
    await expect(
      authService.fetchBackend(`${candidate}/api/auth/login`, {
        method: "POST",
      }),
    ).rejects.toThrow(TypeError);
    expect(fetch).not.toHaveBeenCalled();
    select(null, true);
    expect(bind).toHaveBeenLastCalledWith("active", null);
    const local = { headers: { "X-NoQuitLingo-Local-Profile-Id": "fixture" } };
    await authService.fetchBackend(`${renderer}/api/auth/me`, local);
    select(renderer, true);
    await authService.fetchBackend("/api/auth/me", {});
    expect(fetch.mock.calls).toEqual([
      [`${renderer}/api/auth/me`, local],
      ["/api/auth/me", {}],
    ]);
  });
});
