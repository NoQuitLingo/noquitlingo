import { sign } from "node:crypto";
import { expect, it, vi } from "vitest";
import { validateDecision } from "./catalog";
import {
  createUpdateController,
  sanitizeContext,
  type UpdateCheckResponse,
  type UpdateControllerOptions,
  type UpdateManifest,
  type UpdateOffer,
  type UpdatePreferences,
} from "./index";

// Use an ephemeral test key and a different implementation to sign the fixtures.
const keys = await vi.hoisted(async () =>
  (await import("node:crypto")).generateKeyPairSync("ed25519"),
);
vi.mock("./releaseKey", () => ({
  UPDATE_PUBLIC_KEY: Buffer.from(
    keys.publicKey.export({ format: "jwk" }).x!,
    "base64url",
  ).toString("base64"),
}));

const context = {
  deployment: "hosted",
  backend_version: "v1.0.4-native.1",
  minimum_client_version: null,
} as const;
const target = {
  platform: "android",
  arch: "arm64-v8a",
  distribution: "apk",
  installed_version: "1.5.1",
  installed_build: 42,
  minimum_server_version: null,
} as const;
const apk = "noquitlingo-android-v1.6.1-43-arm64-v8a.apk";
function file(name: string) {
  return {
    name,
    size: 100,
    sha256: "a".repeat(64),
    sha512: "A".repeat(86) + "==",
  };
}
function artifact(name: string, platform: "android" | "windows" = "android") {
  const windows = platform === "windows";
  return {
    ...file(name),
    url: `https://downloads.noquitlingo.com/${windows ? "windows/x64" : "android/arm64-v8a"}/stable/1.6.1/${name}`,
    fallback_url: `https://github.com/NoQuitLingo/noquitlingo/releases/download/${windows ? "desktop" : "mobile"}-v1.6.1/${name}`,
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
const manifest: UpdateManifest = {
  platform: "android",
  arch: "arm64-v8a",
  distribution: "apk",
  version: "1.6.1",
  build: 43,
  channel: "stable",
  minimum_server_version: "1.0.0",
  commit: "b".repeat(40),
  highlights: { "zh-CN": ["支持多语言"] },
  installer: file(apk),
  assets: [file(apk + ".sha256")],
};

function signed(changes: Record<string, unknown> = {}) {
  const payload = JSON.stringify(
    {
      schema: "noquitlingo.release.v1",
      revision: 5,
      expires_at: Math.floor(Date.now() / 1000) + 90 * 86400,
      manifest,
      ...changes,
    },
    null,
    2,
  );
  return {
    payload,
    signature: sign(
      null,
      Buffer.from(payload, "utf8"),
      keys.privateKey,
    ).toString("base64"),
  };
}

const proof = signed();
const available: UpdateCheckResponse = {
  channel: "stable",
  enabled_channels: ["stable", "preview"],
  status: "available",
  mandatory: false,
  latest_version: "1.6.1",
  latest_minimum_server_version: "1.0.0",
  notes: [],
  recommended: offer,
  proof,
};
const current: UpdateCheckResponse = {
  ...available,
  status: "up_to_date",
  recommended: null,
  latest_version: null,
  latest_minimum_server_version: null,
  proof: null,
};
const input = {
  ...target,
  ...sanitizeContext(context),
  channel: "stable",
} as const;
const checkUrl = "https://updates.noquitlingo.com/api/updates/check";
function reply(result: UpdateCheckResponse, url = checkUrl) {
  return Object.defineProperty(new Response(JSON.stringify(result)), "url", {
    value: url,
  });
}

const approve = { type: "install", version: "1.6.1" } as const;
function setup(options: Partial<UpdateControllerOptions> = {}) {
  const fetch = vi.fn<UpdateControllerOptions["fetch"]>(async () =>
    reply(available),
  );
  const install = vi
    .fn<UpdateControllerOptions["install"]>()
    .mockResolvedValue(undefined);
  const controller = createUpdateController({
    target,
    preferences: null,
    savePreferences: vi.fn(),
    install,
    fetch,
    ...options,
  });
  return { controller, fetch, install };
}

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
  const fetch = vi.fn(async () => reply(available));
  const start = () =>
    createUpdateController({
      fetch,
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
  expect(fetch).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(7 * 3600_000);
  const next = start();
  expect(await next.dispatch(startup)).toMatchObject({
    phase: "available",
    prompt: false,
  });
  expect((await next.dispatch({ type: "check" })).prompt).toBe(true);
});

it("only accepts a Windows installer with its own signed blockmap and feed", async () => {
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
  const proof = signed({
    manifest: {
      ...manifest,
      platform: "windows",
      arch: "x64",
      distribution: "nsis",
      build: null,
      installer: file(name),
      assets: [file(name + ".blockmap"), file("latest.yml")],
    },
  });
  const validate = () =>
    validateDecision(input, { ...available, recommended, proof });
  await expect(validate()).resolves.toMatchObject({ revision: 5 });
  recommended.assets[0].sha512 = "B".repeat(86) + "==";
  await expect(validate()).rejects.toThrow("Untrusted update metadata");
  recommended.assets[0] = artifact("latest.yml", "windows");
  recommended.assets[1] = artifact("other.exe.blockmap", "windows");
  await expect(validate()).rejects.toThrow("Untrusted update metadata");
});

it("does not hand an arbitrary mirror or a stale recommendation to the installer", async () => {
  const { controller, fetch, install } = setup();
  fetch.mockResolvedValueOnce(
    reply({
      ...available,
      recommended: {
        ...offer,
        installer: {
          ...offer.installer,
          fallback_url: "https://other.invalid/installer",
        },
      },
    }),
  );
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

it("posts only anonymous installation facts and rejects a redirected catalog", async () => {
  const { controller, fetch } = setup({
    target: { ...target, account: "unused" } as typeof target,
  });
  const server = {
    ...context,
    backend_version: "v1.0.4-native.1+private.example",
    server: "https://private.example",
  };
  const state = await controller.dispatch({ type: "startup", context: server });
  expect(state.phase).toBe("available");
  expect(state).not.toHaveProperty("proof");
  expect(state).not.toHaveProperty("recommended");
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, init] = fetch.mock.calls[0];
  expect(url).toBe(checkUrl);
  expect(init).toMatchObject({
    method: "POST",
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
  });
  expect(init.headers).toEqual({
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  expect(JSON.parse(String(init.body))).toEqual(input);

  fetch.mockResolvedValueOnce(
    reply(available, "https://other.invalid/api/updates/check"),
  );
  expect(await controller.dispatch({ type: "check" })).toMatchObject({
    phase: "error",
    version: null,
  });
});

it("displays only signed highlights for the recommended release", async () => {
  const { controller, fetch } = setup();
  await controller.dispatch({ type: "context", context });
  const notes = [
    { version: offer.version, highlights: { en: ["Changed by the catalog"] } },
    { version: "1.6.0", highlights: { en: ["Unsigned history"] } },
  ];
  fetch.mockResolvedValueOnce(reply({ ...available, notes }));
  expect((await controller.dispatch({ type: "check" })).notes).toEqual([
    { version: offer.version, highlights: manifest.highlights },
  ]);
  const proof = signed({ manifest: { ...manifest, highlights: {} } });
  fetch.mockResolvedValueOnce(reply({ ...available, proof, notes }));
  expect(await controller.dispatch({ type: "check" })).toMatchObject({
    phase: "available",
    notes: [],
  });
});

it("requires an unmodified, unexpired signed payload for every recommendation and null otherwise", async () => {
  await expect(validateDecision(input, current)).resolves.toBeNull();
  await expect(
    validateDecision(input, { ...current, proof }),
  ).rejects.toThrow();
  await expect(
    validateDecision(input, {
      ...current,
      proof: undefined,
    } as unknown as UpdateCheckResponse),
  ).rejects.toThrow();
  for (const invalid of [
    null,
    { ...proof, payload: proof.payload + " " },
    { ...proof, signature: proof.signature.slice(0, -2) },
    signed({ schema: "noquitlingo.release.v2" }),
    signed({ revision: 0 }),
    signed({ revision: 1.5 }),
    signed({ expires_at: Math.floor(Date.now() / 1000) }),
  ]) {
    await expect(
      validateDecision(input, { ...available, proof: invalid }),
    ).rejects.toThrow();
  }
});

it("binds the exact target, release metadata and complete file inventory to the signature", async () => {
  for (const change of [
    { platform: "windows" },
    { arch: "x86_64" },
    { distribution: "nsis" },
    { version: "1.6.2" },
    { build: 44 },
    { channel: "preview" },
    { minimum_server_version: null },
    { installer: { ...manifest.installer, sha256: "b".repeat(64) } },
    { installer: { ...manifest.installer, size: 101 } },
    { assets: [file("unexpected.apk.sha256")] },
    { assets: [] },
    { assets: [...manifest.assets, ...manifest.assets] },
  ]) {
    const proof = signed({ manifest: { ...manifest, ...change } });
    await expect(
      validateDecision(input, { ...available, proof }),
    ).rejects.toThrow();
  }
});

it("persists the highest verified revision across channels, no-offer checks and restarts", async () => {
  let preferences: UpdatePreferences | undefined;
  function start() {
    return setup({
      preferences,
      savePreferences: (next) => {
        preferences = next;
      },
    });
  }
  const first = start();
  await first.controller.dispatch({ type: "startup", context });
  expect(preferences?.highestRevision).toBe(5);
  first.fetch.mockResolvedValueOnce(
    reply({ ...available, channel: "preview", proof: signed({ revision: 4 }) }),
  );
  expect(
    await first.controller.dispatch({ type: "channel", channel: "preview" }),
  ).toMatchObject({ phase: "error", version: null });
  first.fetch.mockResolvedValueOnce(reply({ ...current, channel: "preview" }));
  expect((await first.controller.dispatch({ type: "check" })).phase).toBe(
    "current",
  );
  first.controller.dispose();

  const next = start();
  await next.controller.dispatch({ type: "context", context });
  next.fetch.mockResolvedValueOnce(
    reply({ ...available, proof: signed({ revision: 3 }) }),
  );
  expect(
    (await next.controller.dispatch({ type: "channel", channel: "stable" }))
      .phase,
  ).toBe("error");
  expect((await next.controller.dispatch({ type: "check" })).phase).toBe(
    "available",
  );
});

it("fails closed when the saved revision is invalid or cannot be persisted", async () => {
  expect(() => setup({ preferences: { highestRevision: "5" } })).toThrow();
  const { controller } = setup({
    savePreferences: async () => {
      throw new Error("storage unavailable");
    },
  });
  const snapshots: (string | null)[] = [];
  controller.subscribe((state) => snapshots.push(state.version));
  await controller.dispatch({ type: "startup", context });
  expect(snapshots.every((version) => version === null)).toBe(true);
});

it("invalidates consent on withdrawal or a re-signed replacement, including the same version", async () => {
  const installer = { ...offer.installer, size: 101 };
  const replacement = {
    ...available,
    recommended: { ...offer, installer },
    proof: signed({
      revision: 6,
      manifest: {
        ...manifest,
        installer: { ...manifest.installer, size: 101 },
      },
    }),
  };
  for (const followUp of [
    current,
    replacement,
    { ...available, proof: signed({ revision: 4 }) },
  ]) {
    const { controller, fetch, install } = setup();
    await controller.dispatch({ type: "startup", context });
    fetch.mockResolvedValueOnce(reply(followUp));
    expect(await controller.dispatch(approve)).toMatchObject({
      phase: "error",
      prompt: false,
      version: null,
    });
    await controller.dispatch(approve);
    expect(install).not.toHaveBeenCalled();
  }
});

it("blocks a release withdrawn during staging or expired at native handoff", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  for (const withdrawn of [true, false]) {
    const { controller, fetch, install } = setup();
    await controller.dispatch({ type: "startup", context });
    install.mockImplementationOnce(async (_offer, _signal, authorize) => {
      if (withdrawn) fetch.mockResolvedValueOnce(reply(current));
      const installing = await authorize();
      if (!withdrawn) vi.setSystemTime(Date.now() + 91 * 86400_000);
      installing();
    });
    expect(await controller.dispatch(approve)).toMatchObject({
      phase: "error",
      version: null,
    });
  }
});

it("rechecks the approved release before handing it to the installer", async () => {
  const { controller, fetch, install } = setup();
  await controller.dispatch({ type: "startup", context });
  const handedOff = vi.fn();
  install.mockImplementationOnce(async (_offer, _signal, authorize) => {
    const installing = await authorize();
    installing();
    handedOff(controller.getState().phase);
  });
  await controller.dispatch(approve);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(install.mock.calls[0][0]).toEqual(offer);
  expect(handedOff).toHaveBeenCalledWith("installing");
});
