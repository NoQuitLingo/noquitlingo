import React from "react";
import {
  act,
  cleanupAsync,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";
import { focusManager } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  MediaReadCache,
  PAGE_IMAGE_CACHE_LIMITS,
  type MediaStorage,
} from "@noquitlingo/shared/client-cache";
import { CachedPageImage } from "../components/CachedPageImage";
import { createMobileImageResource } from "../lib/mobileImageResource";
import { createMobileTransientCover } from "../lib/mobileTransientCover";

const fixture = vi.hoisted(() => ({
  authFetch: vi.fn(),
  fetch: vi.fn(),
  hash: vi.fn(),
  generation: 0,
  releases: [] as Array<() => void>,
}));
vi.mock("expo-crypto", async () => {
  const { createHash } = await import("node:crypto");
  return {
    CryptoDigestAlgorithm: { SHA256: "SHA-256" },
    digestStringAsync: async (_algorithm: string, value: string) => {
      await fixture.hash(value);
      return createHash("sha256").update(value).digest("hex");
    },
  };
});
vi.mock("expo/fetch", () => ({ fetch: fixture.fetch }));
vi.mock("@noquitlingo/api", async (load) => ({
  ...(await load<typeof import("@noquitlingo/api")>()),
  authService: {
    getBaseUrl: () => "https://backend.test",
    captureRuntimeGuard: () => {
      const generation = fixture.generation;
      return () => generation === fixture.generation;
    },
    authFetch: fixture.authFetch,
  },
}));
vi.mock("../lib/mobileTransientCover", async (load) => {
  const actual = await load<typeof import("../lib/mobileTransientCover")>();
  return {
    createMobileTransientCover: (
      ...args: Parameters<typeof actual.createMobileTransientCover>
    ) => {
      const file = actual.createMobileTransientCover(...args);
      if (!file) return null;
      const release = vi.fn(file.release);
      fixture.releases.push(release);
      return { ...file, release };
    },
  };
});
let cache: MediaReadCache;
vi.mock("../lib/mobileClientCache", () => ({
  getMobilePageImageCache: () => cache,
}));

const revision = `sha256:${"a".repeat(64)}`;
const validator = "b".repeat(64);
const stable = (rev = revision, variant = "pages/0") =>
  `/api/content/delivery/image/42/${variant}?${new URLSearchParams({ revision: rev })}`;
const server = (rev = revision) =>
  `/api/content/delivery/read/original-image/42/pages/0?${new URLSearchParams({ revision: rev, validator })}`;
const bytes = {
  "image/png": new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]),
  "image/jpeg": new Uint8Array([255, 216, 255, 224, 0, 0, 0, 0, 0, 0, 0, 0]),
};
const image = (mime: keyof typeof bytes = "image/png", status = 200) =>
  new Response(status === 304 ? null : bytes[mime], {
    status,
    headers: {
      "Content-Type": mime,
      "Cache-Control": "private, no-store",
      "Content-Length": String(bytes[mime].length),
      ETag: `"${validator}"`,
    },
  });
const resolution = (rev = revision) =>
  new Response(
    JSON.stringify({
      version: 1,
      selection: {
        kind: "original-image",
        item_id: 42,
        variant: "pages/0",
        revision: rev,
      },
      validator,
      read: {
        url: "https://edge.test/v1/read",
        authorization: "capability",
        capability: "synthetic-capability",
        expires_at: Math.floor(Date.now() / 1000) + 60,
      },
      server: {
        url: server(rev),
        authorization: "session",
        capability: null,
        expires_at: null,
      },
    }),
    {
      headers: {
        "Content-Type": "application/vnd.noquitlingo.delivery+json",
        "Cache-Control": "private, no-store",
      },
    },
  );
const failure = (
  code: string,
  status: number,
  category: string,
  recovery: string,
) =>
  new Response(
    JSON.stringify({ version: 1, error: { code, category, recovery } }),
    {
      status,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "private, no-store",
      },
    },
  );
const source = () => screen.getByTestId("original").props.source;
const view = (uri = stable(), onError = vi.fn()) => (
  <CachedPageImage testID="original" source={{ uri }} onError={onError} />
);
let storage: MediaStorage;
beforeEach(() => {
  fixture.generation = 0;
  fixture.hash.mockReset();
  fixture.releases = [];
  fixture.fetch.mockReset().mockImplementation(async () => image());
  fixture.authFetch
    .mockReset()
    .mockImplementation(async (url, init, transport) =>
      transport(new URL(url, "https://backend.test").href, {
        ...init,
        headers: { ...init.headers, Authorization: "Bearer session-only" },
      }),
    );
  storage = {
    read: vi.fn(async () => ({ generation: 0, entry: null, file: null })),
    commit: vi.fn(async () => "stored" as const),
    revalidate: vi.fn(async () => "stored" as const),
    invalidate: vi.fn(async () => {}),
    usage: async () => ({ entries: 0, bytes: 0 }),
    repair: async () => {},
  };
  cache = new MediaReadCache(
    storage,
    () => Date.now(),
    PAGE_IMAGE_CACHE_LIMITS,
  );
  cache.setScope("alice");
  focusManager.setFocused(true);
});
afterEach(async () => {
  await cleanupAsync();
  cache.dispose();
  fixture.releases.forEach((release) => release());
  focusManager.setFocused(undefined);
  vi.restoreAllMocks();
});

it.each([
  ["image/png", "pages/0", revision],
  ["image/jpeg", "pages/0", revision],
  ["image/png", `images/${"c".repeat(64)}`, "a".repeat(64)],
  ["image/jpeg", `images/${"c".repeat(64)}`, "a".repeat(64)],
] as const)(
  "reuses first-GET %s bytes for %s through authFetch and the shared session without a native URL request",
  async (mime, variant, rev) => {
    fixture.fetch.mockImplementation(async () => image(mime));
    const mounted = render(
      view(
        `${stable(rev, variant)}&token=old&access_token=old&local_profile_id=old&_auth=old`,
      ),
    );
    expect(source()).toBeNull();
    await waitFor(() =>
      expect(source()?.uri).toBe(
        `data:${mime};base64,${Buffer.from(bytes[mime]).toString("base64")}`,
      ),
    );
    expect(fixture.authFetch).toHaveBeenCalledOnce();
    expect(fixture.fetch).toHaveBeenCalledOnce();
    const [url, init] = fixture.fetch.mock.calls[0];
    expect(url).toBe(`https://backend.test${stable(rev, variant)}`);
    expect(new Headers(init.headers).get("X-NoQuitLingo-Accept-Delivery")).toBe(
      "v3",
    );
    expect(new Headers(init.headers).get("Authorization")).toBe(
      "Bearer session-only",
    );
    expect(fixture.hash).toHaveBeenCalledWith(
      JSON.stringify(["original-image-v1", 42, variant, rev]),
    );
    expect(JSON.stringify(fixture.hash.mock.calls)).not.toMatch(
      /old|session-only/,
    );
    expect(source().headers).toBeUndefined();
    expect(source().cacheKey).toBeUndefined();
    expect(screen.getByTestId("original").props.cachePolicy).toBe("none");
    expect(storage.commit).not.toHaveBeenCalled();
    expect(fixture.releases[0]).not.toHaveBeenCalled();
    mounted.unmount();
    expect(fixture.releases[0]).toHaveBeenCalledOnce();
  },
);

it("reads capability bytes without session headers, cookies, tokens or persisted capabilities", async () => {
  fixture.fetch.mockImplementation(async (url) =>
    url.startsWith("https://backend.test") ? resolution() : image("image/jpeg"),
  );
  render(view());
  await waitFor(() => expect(source()?.uri).toMatch(/^data:image\/jpeg/));
  expect(fixture.authFetch).toHaveBeenCalledOnce();
  expect(fixture.fetch).toHaveBeenCalledTimes(2);
  const [url, init] = fixture.fetch.mock.calls[1];
  expect(url).toBe("https://edge.test/v1/read");
  expect(init).toMatchObject({
    credentials: "omit",
    redirect: "manual",
    referrerPolicy: "no-referrer",
  });
  const headers = new Headers(init.headers);
  expect(headers.get("X-NoQuitLingo-Delivery-Capability")).toBe(
    "synthetic-capability",
  );
  for (const name of [
    "Authorization",
    "Cookie",
    "X-NoQuitLingo-Local-Profile-Id",
    "X-NoQuitLingo-Accept-Delivery",
  ])
    expect(headers.has(name)).toBe(false);
  expect(JSON.stringify(fixture.hash.mock.calls)).not.toMatch(
    /capability|session-only/,
  );
  expect(storage.commit).not.toHaveBeenCalled();
});

it("keeps 304 repair on the session's one permitted authenticated server fallback", async () => {
  fixture.fetch
    .mockResolvedValueOnce(resolution())
    .mockResolvedValueOnce(
      failure("capacity_exceeded", 503, "capacity", "fallback"),
    )
    .mockResolvedValueOnce(image("image/png", 304))
    .mockResolvedValueOnce(image());
  render(view());
  await waitFor(() => expect(source()?.uri).toMatch(/^data:image\/png/));
  expect(fixture.authFetch.mock.calls.map(([url]) => url)).toEqual([
    `https://backend.test${stable()}`,
    server(),
    server(),
  ]);
  expect(
    fixture.fetch.mock.calls.filter(([url]) =>
      url.startsWith("https://edge.test"),
    ),
  ).toHaveLength(1);
});

it("renews an expired capability once without changing the exact revision", async () => {
  fixture.fetch
    .mockResolvedValueOnce(resolution())
    .mockResolvedValueOnce(
      failure("capability_expired", 401, "renewal", "renew"),
    )
    .mockResolvedValueOnce(image("image/jpeg"));
  render(view());
  await waitFor(() => expect(source()?.uri).toMatch(/^data:image\/jpeg/));
  const renewal = fixture.authFetch.mock.calls[1][0];
  const url = new URL(renewal, "https://backend.test");
  expect(url.pathname).toBe("/api/content/delivery/image/42/pages/0");
  expect(url.searchParams.get("revision")).toBe(revision);
  expect(url.searchParams.get("validator")).toBe(validator);
  expect([...url.searchParams.keys()]).toEqual(["revision", "validator"]);
});

it.each([
  [
    "malformed JSON",
    () =>
      new Response("{}", {
        headers: {
          "Content-Type": "application/vnd.noquitlingo.delivery+json",
        },
      }),
  ],
  ["wrong revision", () => resolution(`sha256:${"c".repeat(64)}`)],
  ["denied", () => new Response(null, { status: 403 })],
  ["replaced", () => new Response(null, { status: 409 })],
] as const)(
  "fails closed on %s without raw fallback or a focus retry loop",
  async (_label, response) => {
    const onError = vi.fn();
    fixture.fetch.mockImplementation(async () => response());
    render(view(stable(), onError));
    await waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(source()).toBeNull();
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    expect(fixture.authFetch).toHaveBeenCalledOnce();
    expect(fixture.fetch).toHaveBeenCalledOnce();
  },
);

it.each([
  `${stable()}&retry=2`,
  `https://foreign.test${stable()}`,
  stable().replace("/42/", "/0/"),
])(
  "never sends an invalid delivery candidate to an opaque native URL sink: %s",
  async (uri) => {
    const onError = vi.fn();
    render(view(uri, onError));
    await waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(source()).toBeNull();
    expect(fixture.fetch).not.toHaveBeenCalled();
    expect(fixture.authFetch).not.toHaveBeenCalled();
  },
);

it("retires exact-revision display immediately when a new descriptor is pending", async () => {
  const mounted = render(view());
  await waitFor(() => expect(source()?.uri).toMatch(/^data:/));
  fixture.fetch.mockImplementation(() => new Promise(() => {}));
  const replacement = `sha256:${"c".repeat(64)}`;
  mounted.rerender(view(stable(replacement)));
  expect(source()).toBeNull();
  expect(fixture.releases[0]).toHaveBeenCalledOnce();
  await waitFor(() => expect(fixture.authFetch).toHaveBeenCalledTimes(2));
  expect(fixture.hash).toHaveBeenLastCalledWith(
    JSON.stringify(["original-image-v1", 42, "pages/0", replacement]),
  );
});

it.each(["headers", "body"] as const)(
  "rejects A-to-B-to-A completion at %s and releases old display ownership",
  async (phase) => {
    let finish!: () => void;
    fixture.fetch.mockImplementationOnce(() =>
      phase === "headers"
        ? new Promise<Response>((resolve) => {
            finish = () => resolve(image("image/jpeg"));
          })
        : Promise.resolve(
            new Response(
              new ReadableStream({
                start(controller) {
                  controller.enqueue(bytes["image/jpeg"]);
                  finish = () => controller.close();
                },
                cancel() {
                  finish = () => {};
                },
              }),
              { headers: image("image/jpeg").headers },
            ),
          ),
    );
    render(view());
    await waitFor(() => expect(finish).toBeTypeOf("function"));
    act(() => {
      fixture.generation++;
      cache.setScope("bob");
      fixture.generation++;
      cache.setScope("alice");
    });
    await act(async () => finish());
    await waitFor(() => expect(source()?.uri).toMatch(/^data:image\/png/));
    expect(fixture.releases).toHaveLength(1);
    expect(fixture.authFetch).toHaveBeenCalledTimes(2);
  },
);

it("rejects runtime retirement during asynchronous descriptor hashing", async () => {
  let finish!: () => void;
  fixture.hash.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const pending = createMobileImageResource(
    stable(),
    "https://backend.test",
    "pages",
  );
  fixture.generation += 2;
  finish();
  await expect(pending).rejects.toMatchObject({ code: "obsolete" });
  expect(fixture.authFetch).not.toHaveBeenCalled();
});

it("captures runtime before asynchronous descriptor hashing and refuses a retired resource", async () => {
  const resource = await createMobileImageResource(
    stable(),
    "https://backend.test",
    "pages",
  );
  fixture.generation += 2;
  await expect(
    resource!.fetch({ signal: new AbortController().signal, validators: {} }),
  ).rejects.toMatchObject({ code: "obsolete" });
  expect(fixture.authFetch).not.toHaveBeenCalled();
});

it("does not relax the original profile when display capacity is exhausted", async () => {
  const held = Array.from({ length: 64 }, () =>
    createMobileTransientCover(bytes["image/png"], "image/png"),
  );
  try {
    const onError = vi.fn();
    render(view(stable(), onError));
    await waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(source()).toBeNull();
    expect(fixture.authFetch).toHaveBeenCalledOnce();
  } finally {
    held.forEach((file) => file?.release());
  }
});

it("coalesces mounted originals and releases the transient budget only after the last display owner", async () => {
  let finish!: (value: Response) => void;
  fixture.fetch.mockImplementation(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  const second = (
    <CachedPageImage key="second" testID="second" source={{ uri: stable() }} />
  );
  const mounted = render(
    <>
      <CachedPageImage
        key="first"
        testID="original"
        source={{ uri: stable() }}
      />
      {second}
    </>,
  );
  await waitFor(() => expect(fixture.authFetch).toHaveBeenCalledOnce());
  await act(async () => finish(image()));
  await waitFor(() => expect(source()?.uri).toMatch(/^data:/));
  expect(screen.getByTestId("second").props.source.uri).toBe(source().uri);
  expect(fixture.releases).toHaveLength(1);
  mounted.rerender(<>{second}</>);
  expect(fixture.releases[0]).not.toHaveBeenCalled();
  expect(fixture.authFetch).toHaveBeenCalledOnce();
  mounted.unmount();
  expect(fixture.releases[0]).toHaveBeenCalledOnce();
});

it("does not bypass delivery when an advertised response exceeds its bounded profile", async () => {
  const large = new Uint8Array(2 * 1024 * 1024 + 1);
  large.set(bytes["image/png"]);
  const headers = image().headers;
  headers.set("Content-Length", String(large.length));
  fixture.fetch.mockImplementation(
    async () => new Response(large, { headers }),
  );
  const onError = vi.fn();
  render(view(stable(), onError));
  await waitFor(() => expect(onError).toHaveBeenCalledOnce());
  expect(source()).toBeNull();
  expect(fixture.authFetch).toHaveBeenCalledOnce();
  expect(storage.commit).not.toHaveBeenCalled();
  expect(fixture.releases).toHaveLength(0);
});

it("leaves an unadvertised large raw original on its authorized legacy URL without the 2 MiB bound", async () => {
  const raw = `https://backend.test/api/content/asset?${new URLSearchParams({ source_id: "comic:book:0", path: "pages/9", document_revision: revision, token: "legacy-token" })}`;
  const large = new Uint8Array(2 * 1024 * 1024 + 1);
  large.set(bytes["image/png"]);
  fixture.fetch.mockImplementation(
    async () =>
      new Response(large, {
        headers: { "Content-Type": "image/png", "Cache-Control": "no-store" },
      }),
  );
  render(view(raw));
  await waitFor(() => expect(source()?.uri).toBe(raw));
  expect(fixture.authFetch).toHaveBeenCalledOnce();
  expect(
    new Headers(fixture.fetch.mock.calls[0][1].headers).has(
      "X-NoQuitLingo-Accept-Delivery",
    ),
  ).toBe(false);
  expect(fixture.releases).toHaveLength(0);
  expect(screen.getByTestId("original").props.cachePolicy).toBe("none");
});
