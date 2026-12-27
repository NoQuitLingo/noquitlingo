import { expect, it, vi } from "vitest";
import { validateDecision } from "./catalog";
import {
  createUpdateController,
  sanitizeContext,
  type UpdateCheckResponse,
  type UpdateOffer,
  type UpdatePreferences,
} from "./index";

const context = {
  deployment: "hosted",
  backend_version: "v1.0.4-native.1",
  minimum_client_version: null,
} as const;
const target = {
  platform: "android",
  arch: "universal",
  distribution: "apk",
  installed_version: "1.5.1",
  installed_build: 42,
  minimum_server_version: null,
} as const;
const apk = "noquitlingo-android-v1.6.1-43.apk";
function artifact(name: string, platform: "android" | "windows" = "android") {
  const windows = platform === "windows";
  return {
    name,
    size: 100,
    sha256: "a".repeat(64),
    sha512: "A".repeat(86) + "==",
    url: `https://downloads.noquitlingo.com/${windows ? "windows/x64" : "android/universal"}/stable/1.6.1/${name}`,
    fallback_url: `https://github.com/NoQuitLingo/noquitlingo/releases/download/${windows ? "desktop" : "android"}-v1.6.1/${name}`,
  };
}
const offer: UpdateOffer = {
  version: "1.6.1",
  channel: "stable",
  build: 43,
  minimum_server_version: "1.0.0",
  installer: artifact(apk),
  assets: [artifact(apk + ".sha256")],
};
const available: UpdateCheckResponse = {
  channel: "stable",
  enabled_channels: ["stable", "preview"],
  status: "available",
  mandatory: false,
  latest_version: "1.6.1",
  latest_minimum_server_version: "1.0.0",
  notes: [],
  recommended: offer,
};

it("keeps hosted prerelease compatibility without forwarding server identifiers", () => {
  expect(
    sanitizeContext({
      ...context,
      backend_version: "v1.0.4-native.1+internal.site",
    }).backend_version,
  ).toBe("1.0.4-native.1");
  expect(
    sanitizeContext({ ...context, backend_version: "https://private.invalid" })
      .backend_version,
  ).toBeNull();
  expect(
    sanitizeContext({ ...context, deployment: "local" }).backend_version,
  ).toBeNull();
});

it("keeps cooldown and Later across restarts without hiding a manual check", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  let preferences: UpdatePreferences | undefined;
  const check = vi.fn(async () => available);
  const start = () =>
    createUpdateController({
      check,
      target,
      preferences,
      install: vi.fn(),
      savePreferences(next) {
        preferences = next;
      },
    });
  const first = start();
  const startup = { type: "startup", context } as const;
  expect((await first.dispatch(startup)).prompt).toBe(true);
  await first.dispatch({ type: "later", version: "1.6.1" });
  first.dispose();
  await start().dispatch(startup);
  expect(check).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(7 * 3600_000);
  const next = start();
  expect(await next.dispatch(startup)).toMatchObject({
    phase: "available",
    prompt: false,
  });
  expect((await next.dispatch({ type: "check" })).prompt).toBe(true);
});

it("only accepts a Windows installer with its own blockmap and feed", () => {
  const input = {
    ...sanitizeContext(context),
    platform: "windows",
    arch: "x64",
    distribution: "nsis",
    installed_version: "1.5.1",
    channel: "stable",
  } as const;
  const name = "noquitlingo-desktop-1.6.1-win-x64.exe";
  const recommended = {
    ...offer,
    build: null,
    installer: artifact(name, "windows"),
    assets: [
      artifact("latest.yml", "windows"),
      artifact(`${name}.blockmap`, "windows"),
    ],
  };
  const validate = () => validateDecision(input, { ...available, recommended });
  expect(validate).not.toThrow();
  recommended.assets[1] = artifact("other.exe.blockmap", "windows");
  expect(validate).toThrow("Untrusted update metadata");
});

it("does not hand an arbitrary mirror or a stale recommendation to the installer", async () => {
  const install = vi.fn();
  const check = vi
    .fn()
    .mockResolvedValueOnce({
      ...available,
      recommended: {
        ...offer,
        installer: {
          ...offer.installer,
          fallback_url: "https://other.invalid/installer",
        },
      },
    })
    .mockResolvedValue(available);
  const controller = createUpdateController({
    target,
    preferences: null,
    check,
    install,
    savePreferences: vi.fn(),
  });
  const approve = { type: "install", version: "1.6.1" } as const;
  await controller.dispatch({ type: "context", context });
  expect((await controller.dispatch({ type: "check" })).phase).toBe("error");
  await controller.dispatch(approve);
  expect((await controller.dispatch({ type: "check" })).phase).toBe(
    "available",
  );
  await controller.dispatch({
    type: "context",
    context: { ...context, backend_version: null },
  });
  await controller.dispatch(approve);
  expect(install).not.toHaveBeenCalled();
});
