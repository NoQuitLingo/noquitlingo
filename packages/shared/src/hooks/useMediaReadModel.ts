import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useCacheAdmission } from "./useCacheAdmission";
import {
  CacheReadError,
  MEDIA_CACHE_LIMITS,
  type MediaReadCache,
  type MediaResource,
  type MediaReadResult,
} from "../clientCache";

type State = {
  identity: string;
  uri: string | null;
  transient?: true;
  revisionChanged?: true;
  status: "idle" | "loading" | "ready" | "denied" | "unavailable";
};

/** Pure visible-image state. Views own their leases; the cache may retain a
 * bounded warm cover lease across navigation. Platforms own hashing and paint. */
export function useMediaReadModel(options: {
  cache: MediaReadCache;
  identity: string;
  resource: () => Promise<MediaResource | null>;
  fallbackUri: string | null;
  /** Admits cold reads; does not replace an already-held warm cover. */
  enabled?: boolean;
  /** Restore local files without network/new fallbacks; a cold miss stays idle. */
  cacheOnly?: boolean;
  /** Credential-free cover descriptor; omitted for full-size page images. */
  warmKey?: string | null;
}) {
  const {
    cache,
    fallbackUri,
    enabled = true,
    cacheOnly = false,
    warmKey,
  } = options;
  const displayMs = cache.limits?.displayMs ?? MEDIA_CACHE_LIMITS.displayMs;
  const admissionSnapshot = useCacheAdmission(cache);
  const { scope, epoch } = admissionSnapshot;
  const identity = JSON.stringify([
    scope,
    epoch,
    options.identity,
    warmKey ?? null,
  ]);
  const restoreOnly = useRef(cacheOnly);
  useLayoutEffect(() => {
    restoreOnly.current = cacheOnly;
  }, [cacheOnly]);
  const admission = useRef(enabled);
  admission.current = enabled;
  const currentIdentity = useRef(identity);
  currentIdentity.current = identity;
  const factory = useRef(options.resource);
  factory.current = options.resource;
  const warm = scope && warmKey ? cache.warm?.peek(warmKey) : undefined;
  const [state, setState] = useState<State>({
    identity,
    uri: warm?.result.file?.uri ?? null,
    status: warm ? "ready" : "idle",
  });
  const currentState = useRef(state);
  currentState.current = state;
  const controller = useRef<AbortController | null>(null);
  const held = useRef<MediaReadResult | null>(null);
  const denied = useRef<string | null>(null);
  const resourceKey = useRef<string | null>(null);
  const expiry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hiddenRetry = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const mounted = useRef(false);
  const decodeRetries = useRef(0);
  const runRef = useRef<
    (force?: boolean, retryHidden?: boolean) => Promise<void>
  >(async () => undefined);
  const release = useCallback(() => {
    clearTimeout(hiddenRetry.current);
    hiddenRetry.current = undefined;
    if (expiry.current) clearTimeout(expiry.current);
    expiry.current = undefined;
    held.current?.file?.release();
    held.current = null;
  }, []);
  const run = useCallback(
    async (force = false, retryHidden = true) => {
      clearTimeout(hiddenRetry.current);
      hiddenRetry.current = undefined;
      if (!scope || !mounted.current || (!force && denied.current === identity))
        return;
      if (force) denied.current = null;
      controller.current?.abort();
      const cacheOnly = restoreOnly.current;
      // Read mode is not display identity. Keep an already-admitted remote
      // fallback while hidden, without installing one on a cold cache-only miss.
      const retainedFallback =
        currentState.current.identity === identity &&
        currentState.current.uri === fallbackUri;
      const fallback = cacheOnly && !retainedFallback ? null : fallbackUri;
      const active = new AbortController();
      controller.current = active;
      const current = () =>
        mounted.current &&
        controller.current === active &&
        !active.signal.aborted &&
        currentIdentity.current === identity &&
        cache.getAdmission() === admissionSnapshot;
      const retryRestoration = () => {
        if (cacheOnly && retryHidden && current() && !held.current?.file) {
          hiddenRetry.current = setTimeout(() => {
            if (current() && restoreOnly.current)
              void runRef.current(false, false);
          }, 750);
        }
      };
      const accept = (result: MediaReadResult) => {
        if (!current()) {
          result.file?.release();
          return;
        }
        // A failed optional publication must not replace a usable mounted file
        // with a remote fallback URI (and restart its image request/decoding).
        if (!result.file && held.current?.file) return;
        if (warmKey && resourceKey.current && cache.warm)
          result = cache.warm.remember(warmKey, resourceKey.current, result);
        release();
        held.current = result;
        setState({
          identity,
          uri: result.file?.uri ?? fallback,
          ...(result.transient ? { transient: true } : {}),
          status:
            result.file || fallback
              ? "ready"
              : cacheOnly
                ? "idle"
                : "unavailable",
        });
        if (
          result.file &&
          !result.transient &&
          result.updatedAt + displayMs > Date.now()
        )
          expiry.current = setTimeout(
            () => {
              if (
                !mounted.current ||
                currentIdentity.current !== identity ||
                cache.getAdmission() !== admissionSnapshot ||
                held.current !== result
              )
                return;
              // Age requests validation; only access/identity changes or decode
              // failure may withdraw this mounted lease.
              void runRef.current();
            },
            Math.max(0, result.updatedAt + displayMs - Date.now()),
          );
      };
      const freshMs = cache.limits?.freshMs ?? MEDIA_CACHE_LIMITS.freshMs;
      // Viewport admission and hot-tier eviction do not revoke the mounted
      // view's lease. Reuse it even when the warm tier no longer has an entry.
      if (
        !force &&
        held.current?.file &&
        !held.current.transient &&
        Date.now() < held.current.updatedAt + freshMs
      )
        return;
      // Join a bounded local preparation before duplicating its hash/read.
      // Navigation retires this view, not the cache-owned preparation; account
      // and access invalidation still retire both owners through the cache.
      const preparing =
        !force && admission.current && warmKey && !cache.warm?.peek(warmKey)
          ? cache.warm?.pending(warmKey)
          : undefined;
      if (preparing) {
        await preparing;
        if (!current()) return;
      }
      const snapshot = warmKey ? cache.warm?.peek(warmKey) : undefined;
      const restored =
        snapshot && warmKey ? cache.warm.acquire(warmKey) : undefined;
      if (restored) {
        resourceKey.current = snapshot!.key;
        accept(restored);
        if (!force && Date.now() < restored.updatedAt + freshMs) return;
      }
      if (!admission.current) return;
      // A mounted remote fallback has no file lease. Keep it during ordinary
      // validation too; only a local warm snapshot requires a held lease.
      setState((previous) =>
        previous.identity === identity &&
        previous.uri &&
        (!warmKey || held.current || previous.uri === fallbackUri)
          ? previous
          : { identity, uri: null, status: "loading" },
      );
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const resource = await factory.current();
          if (!current()) return;
          resourceKey.current = resource?.key ?? null;
          if (!resource) {
            release();
            if (warmKey) cache.warm?.remove(warmKey);
            setState({
              identity,
              uri: fallback,
              status: fallback ? "ready" : cacheOnly ? "idle" : "unavailable",
            });
            return;
          }
          const result = await cache.read(resource, {
            signal: active.signal,
            force,
            cacheOnly,
            onCached: accept,
          });
          accept(result);
          if (!result.file) retryRestoration();
          return;
        } catch (error) {
          if (!current()) return;
          if (
            error instanceof CacheReadError &&
            error.code === "obsolete" &&
            attempt === 0 &&
            denied.current !== identity
          )
            continue;
          if (
            error instanceof CacheReadError &&
            ["delivery-terminal", "revision-changed"].includes(error.code)
          ) {
            denied.current = identity;
            if (resourceKey.current) cache.warm?.clear(resourceKey.current);
            release();
            setState({
              identity,
              uri: null,
              status: "unavailable",
              ...(error.code === "revision-changed"
                ? { revisionChanged: true }
                : {}),
            });
            return;
          }
          if (
            denied.current === identity ||
            (error instanceof CacheReadError &&
              ["unauthorized", "forbidden", "not-found"].includes(error.code))
          ) {
            denied.current = identity;
            release();
            setState({ identity, uri: null, status: "denied" });
            return;
          }
          if (held.current?.file) return;
          release();
          setState({
            identity,
            uri: fallback,
            status: fallback ? "ready" : cacheOnly ? "idle" : "unavailable",
          });
          retryRestoration();
          return;
        }
      }
    },
    [
      admissionSnapshot,
      cache,
      displayMs,
      fallbackUri,
      identity,
      release,
      scope,
      warmKey,
    ],
  );
  runRef.current = run;
  useEffect(() => {
    mounted.current = true;
    denied.current = null;
    resourceKey.current = null;
    decodeRetries.current = 0;
    const unsubscribe = cache.subscribe((change) => {
      if (change.kind === "scope") {
        // Withdraw synchronously; the shared admission snapshot starts a new
        // owner even when React batches A -> null/B -> A into one render.
        controller.current?.abort();
        release();
        setState({ identity, uri: null, status: "idle" });
        return;
      }
      if (
        change.scope !== scope ||
        (change.key && change.key !== resourceKey.current)
      )
        return;
      if (
        change.kind === "denied" ||
        change.kind === "revision-changed" ||
        change.kind === "delivery-terminal"
      ) {
        denied.current = identity;
        controller.current?.abort();
        release();
        setState({
          identity,
          uri: null,
          status: change.kind === "denied" ? "denied" : "unavailable",
          ...(change.kind === "revision-changed"
            ? { revisionChanged: true }
            : {}),
        });
      } else if (denied.current !== identity) {
        release();
        // Withdraw before a synchronous cache-only retry can reuse the fallback.
        currentState.current = { identity, uri: null, status: "loading" };
        setState(currentState.current);
        void runRef.current();
      }
    });
    return () => {
      mounted.current = false;
      controller.current?.abort();
      unsubscribe();
      release();
    };
  }, [cache, identity, release, run, scope]);
  // Admission can change after a warm cover is already painted. Keep the
  // subscription, expiry timer and view lease owned by media identity alone.
  useEffect(() => {
    void run();
  }, [enabled, cacheOnly, run]);
  const failed = useCallback(() => {
    if (currentIdentity.current !== identity || denied.current === identity)
      return false;
    const local = !!held.current?.file;
    if (warmKey) cache.warm?.remove(warmKey);
    release();
    // A hidden decode failure cannot download a replacement and must not spend
    // the visible owner's one repair attempt on rereading the same bad file.
    if (restoreOnly.current) {
      setState({ identity, uri: null, status: "idle" });
      return false;
    }
    if (local && decodeRetries.current++ === 0) {
      void runRef.current(true);
      return true;
    }
    if (local && fallbackUri) {
      setState({ identity, uri: fallbackUri, status: "ready" });
      return true;
    }
    setState({ identity, uri: null, status: "unavailable" });
    return false;
  }, [cache, fallbackUri, identity, release, warmKey]);
  return {
    revisionChanged:
      state.identity === identity &&
      Boolean(scope) &&
      enabled &&
      state.revisionChanged === true,
    data:
      state.identity === identity &&
      scope &&
      (enabled || warm || (warmKey && held.current?.file))
        ? {
            uri: state.uri,
            status: state.status,
            ...(state.transient ? { transient: true as const } : {}),
          }
        : { uri: null, status: "idle" as const },
    actions: { retry: () => run(true), revalidate: () => run(false), failed },
  };
}
