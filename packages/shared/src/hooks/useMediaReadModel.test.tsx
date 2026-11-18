import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useMediaReadModel } from "./useMediaReadModel";
import { WarmMediaLeases } from "../clientCache/media/warmMediaLeases";
import {
  MEDIA_CACHE_LIMITS,
  CacheReadError,
  type MediaCacheChange,
  type MediaReadCache,
  type MediaReadResult,
  type MediaResource,
} from "../clientCache";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let renderer: ReactTestRenderer | undefined;
let model: ReturnType<typeof useMediaReadModel>;
let scope: string | null;
let cache: MediaReadCache;
const listeners = new Set<(event: MediaCacheChange) => void>();
const read = vi.fn<MediaReadCache["read"]>();
const resource: MediaResource = {
  key: "a".repeat(64),
  fetch: async () => {
    throw new Error("Not used by model fixture");
  },
};
const factory = vi.fn(async () => resource as MediaResource | null);
const never = () => new Promise<MediaReadResult>(() => undefined);
const emit = (event: MediaCacheChange) => {
  if (event.kind === "scope" || event.scope === scope)
    cache.warm.clear(event.kind === "scope" ? undefined : event.key);
  for (const listener of listeners) listener(event);
};
const image = (
  uri = "blob:cached",
  updatedAt = Date.now(),
): MediaReadResult => ({
  file: { uri, bytes: 12, release: vi.fn() },
  updatedAt,
  source: "disk",
  refreshFailed: false,
});
const flush = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
};
function View({
  enabled = true,
  warmKey,
  cacheOnly = false,
  fallbackUri = "https://backend.test/cover",
}: {
  enabled?: boolean;
  warmKey?: string;
  cacheOnly?: boolean;
  fallbackUri?: string | null;
}) {
  model = useMediaReadModel({
    cache,
    identity: "cover-a",
    resource: factory,
    fallbackUri,
    enabled,
    warmKey,
    cacheOnly,
  });
  return <img src={model.data.uri ?? undefined} />;
}
const mount = async (enabled = true) => {
  await act(async () => {
    renderer = create(<View enabled={enabled} />);
  });
  await flush();
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  const original = console.error;
  vi.spyOn(console, "error").mockImplementation((...args) => {
    if (!String(args[0]).includes("react-test-renderer is deprecated"))
      original(...args);
  });
  listeners.clear();
  scope = "alice";
  read.mockReset().mockImplementation(never);
  factory.mockReset().mockResolvedValue(resource);
  let admission: { scope: string | null; epoch: number } = { scope, epoch: 0 };
  cache = {
    warm: new WarmMediaLeases(MEDIA_CACHE_LIMITS.displayMs),
    read,
    getScope: () => scope,
    getAdmission: () => {
      if (admission.scope !== scope)
        admission = { scope, epoch: admission.epoch + 1 };
      return admission;
    },
    subscribe: (listener: (event: MediaCacheChange) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  } as unknown as MediaReadCache;
});
afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  cache.warm.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("takes over pending local preparation without another hash or cache read", async () => {
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => (finish = resolve));
  const prepared = image("blob:prepared");
  const preparing = cache.warm.prepare("cover", async (signal) => {
    await gate;
    if (!signal.aborted)
      cache.warm.remember("cover", resource.key, prepared).file!.release();
  });
  await act(async () => {
    renderer = create(<View warmKey="cover" />);
  });
  expect(factory).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  await act(async () => {
    finish();
    await preparing;
  });
  expect(model.data).toMatchObject({ uri: "blob:prepared", status: "ready" });
  expect(factory).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  await act(async () => renderer!.unmount());
  renderer = undefined;
  cache.warm.clear();
  expect(prepared.file!.release).toHaveBeenCalledOnce();
});

it.each(["miss", "failure"])(
  "continues ordinary acquisition after preparation %s",
  async (outcome) => {
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => (finish = resolve));
    const preparing = cache.warm.prepare("cover", async () => {
      await gate;
      if (outcome === "failure") throw new Error("Optional local failure");
    });
    read.mockResolvedValue(image("blob:ordinary"));
    await act(async () => {
      renderer = create(<View warmKey="cover" />);
    });
    expect(read).not.toHaveBeenCalled();
    await act(async () => {
      finish();
      await preparing;
    });
    expect(factory).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledWith(
      resource,
      expect.objectContaining({ cacheOnly: false }),
    );
    expect(model.data.uri).toBe("blob:ordinary");
  },
);

it("does not resume an unmounted consumer when preparation finishes", async () => {
  let finish!: () => void;
  const preparing = cache.warm.prepare(
    "cover",
    () => new Promise<void>((resolve) => (finish = resolve)),
  );
  await act(async () => {
    renderer = create(<View warmKey="cover" />);
  });
  await act(async () => renderer!.unmount());
  renderer = undefined;
  await act(async () => {
    finish();
    await preparing;
  });
  expect(factory).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});

it("does not delay explicit validation behind optional preparation", async () => {
  const preparing = cache.warm.prepare(
    "cover",
    () => new Promise<void>(() => undefined),
  );
  read.mockResolvedValue(image("blob:validated"));
  await act(async () => {
    renderer = create(<View warmKey="cover" />);
  });
  expect(read).not.toHaveBeenCalled();
  await act(async () => {
    await model.actions.retry();
  });
  expect(read).toHaveBeenCalledWith(
    resource,
    expect.objectContaining({ force: true }),
  );
  expect(model.data.uri).toBe("blob:validated");
  await act(async () => {
    cache.warm.clear();
    await preparing;
  });
  expect(read).toHaveBeenCalledOnce();
});

it.each([false, true])(
  "settles a null file without a fallback as unavailable (cacheOnly=%s)",
  async (cacheOnly) => {
    read.mockResolvedValueOnce({ ...image(), file: null });
    await act(async () => {
      renderer = create(<View cacheOnly={cacheOnly} fallbackUri={null} />);
    });
    await flush();
    expect(model.data).toEqual({
      uri: null,
      status: cacheOnly ? "idle" : "unavailable",
    });
  },
);

it("retires cached and warm bytes on a managed terminal failure, with explicit retry only", async () => {
  const cached = image();
  read.mockImplementationOnce(async (_resource, options) => {
    options?.onCached?.(cached);
    throw new CacheReadError("delivery-terminal");
  });
  await act(async () => {
    renderer = create(<View warmKey="cover" />);
  });
  await flush();
  expect(model.data).toEqual({ uri: null, status: "unavailable" });
  expect(cached.file!.release).toHaveBeenCalledOnce();
  expect(cache.warm.peek("cover")).toBeUndefined();
  await act(async () => {
    expect(model.actions.failed()).toBe(false);
    await model.actions.revalidate();
    emit({ kind: "invalidate", scope, key: resource.key });
    await vi.advanceTimersByTimeAsync(MEDIA_CACHE_LIMITS.displayMs);
  });
  expect(read).toHaveBeenCalledOnce();
  expect(model.data.uri).toBeNull();
  read.mockResolvedValueOnce(image("blob:explicit"));
  await act(async () => model.actions.retry());
  expect(model.data).toEqual({ uri: "blob:explicit", status: "ready" });
});

it.each(["delivery-terminal", "denied"] as const)(
  "blocks late decode failures after %s event withdrawal",
  async (kind) => {
    const cached = image();
    read.mockResolvedValueOnce(cached);
    await act(async () => {
      renderer = create(<View warmKey="cover" />);
    });
    await flush();
    await act(async () => {
      emit({ kind, scope, key: resource.key });
    });
    const expected = {
      uri: null,
      status: kind === "denied" ? "denied" : "unavailable",
    };
    expect(model.data).toEqual(expected);
    await act(async () => {
      expect(model.actions.failed()).toBe(false);
      await model.actions.revalidate();
    });
    expect(read).toHaveBeenCalledOnce();
    expect(model.data).toEqual(expected);
    expect(cached.file!.release).toHaveBeenCalledOnce();
    expect(cache.warm.peek("cover")).toBeUndefined();
  },
);

it.each(["miss", "failure", "unsupported"])(
  "keeps a cache-only %s silent without a remote fallback, then loads when selected",
  async (reason) => {
    if (reason === "miss")
      read.mockResolvedValueOnce({ ...image(), file: null });
    if (reason === "failure")
      read.mockRejectedValueOnce(new Error("storage unavailable"));
    if (reason === "unsupported") factory.mockResolvedValueOnce(null);
    await act(async () => {
      renderer = create(<View cacheOnly />);
    });
    await flush();
    expect(model.data).toEqual({ uri: null, status: "idle" });
    if (reason !== "unsupported")
      expect(read).toHaveBeenCalledWith(
        resource,
        expect.objectContaining({ cacheOnly: true }),
      );
    read.mockResolvedValueOnce(image());
    await act(async () => renderer!.update(<View />));
    await flush();
    expect(read).toHaveBeenLastCalledWith(
      resource,
      expect.objectContaining({ cacheOnly: false }),
    );
    expect(model.data.uri).toBe("blob:cached");
  },
);

it.each([false, true])(
  "gives hidden file restoration one idle retry, not a loop (still missing=%s)",
  async (missing) => {
    read.mockResolvedValueOnce({ ...image(), file: null });
    read.mockResolvedValue(missing ? { ...image(), file: null } : image());
    await act(async () => {
      renderer = create(<View cacheOnly />);
    });
    await flush();
    expect(model.data.status).toBe("idle");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(750);
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(read.mock.calls.every(([, options]) => options?.cacheOnly)).toBe(
      true,
    );
    expect(model.data.uri).toBe(missing ? null : "blob:cached");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(read).toHaveBeenCalledTimes(2);
  },
);

it("keeps a restored stale file leased while selection starts ordinary validation", async () => {
  const restored = image(
    "blob:cached",
    Date.now() - MEDIA_CACHE_LIMITS.freshMs - 1,
  );
  read.mockResolvedValueOnce(restored);
  await act(async () => {
    renderer = create(<View cacheOnly warmKey="cover" />);
  });
  await flush();
  expect(model.data.uri).toBe("blob:cached");
  read.mockImplementation(never);
  await act(async () => renderer!.update(<View warmKey="cover" />));
  await flush();
  expect(read).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenLastCalledWith(
    resource,
    expect.objectContaining({ cacheOnly: false }),
  );
  expect(model.data.uri).toBe("blob:cached");
  expect(restored.file!.release).not.toHaveBeenCalled();
});

it("does not spend the visible decode repair on a hidden corrupt file", async () => {
  read
    .mockResolvedValueOnce(image())
    .mockResolvedValueOnce(image())
    .mockResolvedValueOnce(image("blob:repaired"));
  await act(async () => {
    renderer = create(<View cacheOnly />);
  });
  await flush();
  act(() => {
    model.actions.failed();
  });
  expect(model.data.status).toBe("idle");
  expect(read).toHaveBeenCalledOnce();
  await act(async () => renderer!.update(<View />));
  await flush();
  act(() => {
    model.actions.failed();
  });
  await flush();
  expect(read).toHaveBeenLastCalledWith(
    resource,
    expect.objectContaining({ cacheOnly: false, force: true }),
  );
  expect(model.data.uri).toBe("blob:repaired");
});

it("does not bypass a hidden cover denial when its page becomes visible", async () => {
  read.mockResolvedValueOnce(image());
  await act(async () => {
    renderer = create(<View cacheOnly />);
  });
  await flush();
  act(() =>
    emit({ kind: "denied", scope, key: resource.key, reason: "forbidden" }),
  );
  await act(async () => renderer!.update(<View />));
  await flush();
  expect(model.data.status).toBe("denied");
  expect(read).toHaveBeenCalledOnce();
});

it("retires a held image and late response across a batched A -> B -> A switch", async () => {
  const old = image();
  const late = image("blob:late");
  const fresh = image("blob:reopened");
  let finish!: (result: MediaReadResult) => void;
  let signal!: AbortSignal;
  read
    .mockImplementationOnce((_resource, options) => {
      signal = options!.signal!;
      options?.onCached?.(old);
      return new Promise((resolve) => {
        finish = resolve;
      });
    })
    .mockResolvedValue(fresh);
  await mount();
  expect(model.data.uri).toBe("blob:cached");
  await act(async () => {
    scope = "bob";
    emit({ kind: "scope", scope });
    scope = "alice";
    emit({ kind: "scope", scope });
  });
  await flush();
  expect(signal.aborted).toBe(true);
  expect(old.file!.release).toHaveBeenCalledOnce();
  expect(model.data.uri).toBe("blob:reopened");
  await act(async () => finish(late));
  expect(late.file!.release).toHaveBeenCalledOnce();
  expect(model.data.uri).toBe("blob:reopened");
});

it.each([true, false])(
  "does not inherit a denied image in a new admission (batched=%s)",
  async (batched) => {
    read.mockResolvedValue(image());
    await mount();
    await act(async () => {
      emit({ kind: "denied", scope, key: resource.key, reason: "forbidden" });
      emit({ kind: "invalidate", scope, key: resource.key });
    });
    expect(model.data.status).toBe("denied");
    read.mockResolvedValue(image("blob:allowed-again"));
    await act(async () => {
      scope = "bob";
      emit({ kind: "scope", scope });
      if (batched) {
        scope = "alice";
        emit({ kind: "scope", scope });
      }
    });
    if (!batched) {
      await flush();
      await act(async () => {
        scope = "alice";
        emit({ kind: "scope", scope });
      });
    }
    await flush();
    expect(model.data).toEqual({ uri: "blob:allowed-again", status: "ready" });
  },
);

it("withdraws a previously displayed page on revision conflict without an automatic retry loop", async () => {
  const old = image();
  read.mockImplementation((_resource, options) => {
    options?.onCached?.(old);
    return never();
  });
  await mount();
  await act(async () => {
    emit({ kind: "revision-changed", scope, key: resource.key });
    emit({ kind: "invalidate", scope, key: resource.key });
  });
  await flush();
  expect(model.data).toEqual({ uri: null, status: "unavailable" });
  expect(old.file!.release).toHaveBeenCalledOnce();
  expect(read).toHaveBeenCalledOnce();
  expect(model.revisionChanged).toBe(true);
});

it("shows a local URI before network completion and releases leases on replacement", async () => {
  const cached = image();
  const fresh = image("blob:fresh");
  let resolve!: (result: MediaReadResult) => void;
  read.mockImplementation((_resource, options) => {
    options?.onCached?.(cached);
    return new Promise((yes) => {
      resolve = yes;
    });
  });
  await mount();
  expect(model.data.uri).toBe("blob:cached");
  expect(cached.file!.release).not.toHaveBeenCalled();
  await act(async () => resolve(fresh));
  await flush();
  expect(model.data.uri).toBe("blob:fresh");
  expect(cached.file!.release).toHaveBeenCalledOnce();
  await act(async () => renderer!.unmount());
  renderer = undefined;
  expect(fresh.file!.release).toHaveBeenCalledOnce();
});

it("does not start prefetch before the platform marks a lazy image visible", async () => {
  await mount(false);
  expect(factory).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  read.mockResolvedValueOnce(image());
  await act(async () => renderer!.update(<View enabled />));
  await flush();
  expect(model.data.uri).toBe("blob:cached");
  expect(read).toHaveBeenCalledOnce();
});

it("clears a revoked image, blocks automatic retry, and permits explicit retry", async () => {
  read.mockResolvedValueOnce(image());
  await mount();
  await act(async () => {
    emit({ kind: "denied", scope, key: resource.key, reason: "forbidden" });
    emit({ kind: "invalidate", scope, key: resource.key });
  });
  expect(model.data).toEqual({ uri: null, status: "denied" });
  await act(async () => model.actions.revalidate());
  expect(read).toHaveBeenCalledOnce();
  read.mockResolvedValueOnce(image("blob:verified"));
  await act(async () => model.actions.retry());
  expect(model.data.uri).toBe("blob:verified");
});

it("ignores another image's 404 without hiding a valid cover", async () => {
  read.mockResolvedValueOnce(image());
  await mount();
  await act(async () => {
    emit({ kind: "denied", scope, key: "b".repeat(64), reason: "not-found" });
    emit({ kind: "invalidate", scope, key: "b".repeat(64) });
  });
  expect(model.data.uri).toBe("blob:cached");
  expect(read).toHaveBeenCalledOnce();
});

it("hides the previous account immediately and releases its delayed image", async () => {
  let resolve!: (result: MediaReadResult) => void;
  read.mockImplementationOnce(
    () =>
      new Promise((yes) => {
        resolve = yes;
      }),
  );
  await mount();
  await act(async () => {
    scope = "bob";
    emit({ kind: "scope", scope });
  });
  expect(model.data.uri).toBeNull();
  const obsolete = image("blob:alice");
  await act(async () => resolve(obsolete));
  await flush();
  expect(model.data.uri).toBeNull();
  expect(obsolete.file!.release).toHaveBeenCalledOnce();
});

it("keeps a mounted image past cache age while background validation remains suspended", async () => {
  const cached = image(
    "blob:expiring",
    Date.now() - MEDIA_CACHE_LIMITS.displayMs + 20,
  );
  read.mockResolvedValueOnce(cached);
  await mount();
  await act(async () => {
    void model.actions.revalidate();
  });
  await flush();
  expect(model.data.uri).toBe("blob:expiring");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(25);
  });
  expect(model.data.uri).toBe("blob:expiring");
  expect(model.data.status).toBe("ready");
  expect(cached.file!.release).not.toHaveBeenCalled();
});

it.each(["scope", "denial", "clear"] as const)(
  "retains an admitted remote fallback during refresh and cache-only reads, not across %s withdrawal",
  async (withdrawal) => {
    read.mockRejectedValueOnce(new Error("storage unavailable"));
    await act(async () => {
      renderer = create(<View warmKey="cover" />);
    });
    expect(model.data).toEqual({
      uri: "https://backend.test/cover",
      status: "ready",
    });
    await act(async () => {
      void model.actions.revalidate();
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(model.data.uri).toBe("https://backend.test/cover");
    read.mockResolvedValue({ ...image(), file: null });
    await act(async () => {
      renderer!.update(<View cacheOnly warmKey="cover" />);
    });
    expect(model.data).toEqual({
      uri: "https://backend.test/cover",
      status: "ready",
    });
    expect(read).toHaveBeenLastCalledWith(
      resource,
      expect.objectContaining({ cacheOnly: true }),
    );
    await act(async () => {
      if (withdrawal === "scope") {
        scope = null;
        emit({ kind: "scope", scope });
      } else if (withdrawal === "denial") {
        emit({ kind: "denied", scope, reason: "forbidden" });
      } else {
        emit({ kind: "invalidate", scope });
      }
    });
    expect(model.data.uri).toBeNull();
  },
);

it("uses a live source for intentionally non-persistent images and stops on decode failure", async () => {
  factory.mockResolvedValue(null);
  await mount();
  expect(model.data.uri).toBe("https://backend.test/cover");
  expect(read).not.toHaveBeenCalled();
  let handled = true;
  await act(async () => {
    handled = model.actions.failed();
  });
  expect(handled).toBe(false);
  expect(model.data.uri).toBeNull();
});

it("keeps a stale warm cover while storage and validation wait, then withdraws it on denial", async () => {
  const cached = image(
    "blob:warm",
    Date.now() - MEDIA_CACHE_LIMITS.freshMs - 1,
  );
  cache.warm.remember("cover", resource.key, cached).file!.release();
  await act(async () => {
    renderer = create(<View warmKey="cover" />);
  });
  expect(model.data.uri).toBe("blob:warm");
  expect(read).toHaveBeenCalledOnce();
  await act(async () => {
    emit({ kind: "denied", scope, key: resource.key, reason: "forbidden" });
  });
  expect(model.data.uri).toBeNull();
  expect(cache.warm.peek("cover")).toBeUndefined();
  expect(cached.file!.release).toHaveBeenCalledOnce();
});

it.each(["expiry", "denial", "scope"] as const)(
  "distinguishes cache age from real withdrawal for an evicted lazy warm cover: %s",
  async (withdrawal) => {
    const cached = image(
      "blob:warm",
      Date.now() - MEDIA_CACHE_LIMITS.displayMs + 20,
    );
    cache.warm.remember("cover", resource.key, cached).file!.release();
    await act(async () => {
      renderer = create(<View enabled={false} warmKey="cover" />);
    });
    cache.warm.clear(); // The mounted view still owns its lease.
    await act(async () => {
      renderer!.update(<View enabled={false} warmKey="cover" />);
    });
    expect(model.data.uri).toBe("blob:warm");
    expect(cached.file!.release).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();

    await act(async () => {
      if (withdrawal === "expiry") {
        await vi.advanceTimersByTimeAsync(25);
      } else if (withdrawal === "denial") {
        emit({ kind: "denied", scope, key: resource.key, reason: "forbidden" });
      } else {
        scope = "bob";
        emit({ kind: "scope", scope });
      }
    });
    if (withdrawal === "expiry") {
      expect(model.data.uri).toBe("blob:warm");
      expect(cached.file!.release).not.toHaveBeenCalled();
    } else {
      expect(model.data.uri).toBeNull();
      expect(cached.file!.release).toHaveBeenCalledOnce();
    }
    expect(read).not.toHaveBeenCalled();
  },
);

it("does not reuse a warm image for a new descriptor or retain a failed local decode", async () => {
  const cached = image("blob:warm");
  cache.warm.remember("cover-v1", resource.key, cached).file!.release();
  await act(async () => {
    renderer = create(<View warmKey="cover-v1" />);
  });
  expect(model.data.uri).toBe("blob:warm");
  expect(read).not.toHaveBeenCalled();
  await act(async () => {
    model.actions.failed();
  });
  expect(cache.warm.peek("cover-v1")).toBeUndefined();
  expect(cached.file!.release).toHaveBeenCalledOnce();
  expect(read).toHaveBeenCalledOnce();
  await act(async () => {
    renderer!.update(<View warmKey="cover-v2" />);
  });
  expect(model.data.uri).toBeNull();
});

it("retries a missing local file once before handing off to the live source", async () => {
  read.mockResolvedValueOnce(image("blob:missing"));
  await mount();
  read.mockResolvedValueOnce(image("blob:replacement"));
  await act(async () => {
    expect(model.actions.failed()).toBe(true);
  });
  await flush();
  expect(model.data.uri).toBe("blob:replacement");
  await act(async () => {
    expect(model.actions.failed()).toBe(true);
  });
  expect(model.data.uri).toBe("https://backend.test/cover");
  expect(read).toHaveBeenCalledTimes(2);
});
