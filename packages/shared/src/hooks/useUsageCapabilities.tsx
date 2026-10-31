import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type PropsWithChildren,
} from "react";
import {
  authService,
  usageApi,
  isUsageErrorCode,
  type UsageSnapshot,
} from "@lumoralingo/api";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import { useCacheAdmission } from "./useCacheAdmission";

export type UsageFeatureId = UsageSnapshot["features"][number]["id"];

interface UsageCapabilities {
  snapshot: UsageSnapshot | null;
  status: "unmanaged" | "loading" | "ready" | "error";
  isEnabled(feature: UsageFeatureId): boolean;
  canGenerate(feature: UsageFeatureId): boolean;
  refresh(): void;
  reportFailure(feature: UsageFeatureId, error: unknown): void;
}

// Shared hooks can also be embedded in independent/self-hosted clients. Product
// roots install the provider and wait for the server's effective capabilities.
const UsageContext = createContext<UsageCapabilities>({
  snapshot: null,
  status: "unmanaged",
  isEnabled: () => true,
  canGenerate: () => true,
  refresh: () => {},
  reportFailure: () => {},
});

export function UsageCapabilitiesProvider({
  cache,
  children,
}: PropsWithChildren<{ cache: ClientReadCache }>) {
  const admission = useCacheAdmission(cache);
  const [revision, setRevision] = useState(0);
  const [blocked, setBlocked] = useState<{
    admission: typeof admission;
    features: UsageFeatureId[];
  } | null>(null);
  const refresh = useCallback(() => {
    if (cache.getAdmission() !== admission) return;
    setBlocked(null);
    setRevision((value) => value + 1);
  }, [admission, cache]);
  const reportFailure = useCallback(
    (feature: UsageFeatureId, error: unknown) => {
      if (
        cache.getAdmission() !== admission ||
        !error ||
        typeof error !== "object" ||
        !isUsageErrorCode((error as { code?: unknown }).code)
      )
        return;
      // A rejected automatic action stays paused until an explicit refresh or
      // account change; polling metadata never automatically retries paid work.
      setBlocked((previous) => ({
        admission,
        features: [
          ...new Set([
            ...(previous?.admission === admission ? previous.features : []),
            feature,
          ]),
        ],
      }));
    },
    [admission, cache],
  );
  const [result, setResult] = useState<{
    admission: typeof admission;
    revision: number;
    current(): boolean;
    snapshot: UsageSnapshot | null;
  } | null>(null);

  useEffect(
    () =>
      authService.subscribeAccessToken(() => setRevision((value) => value + 1)),
    [],
  );
  useEffect(() => {
    if (!admission.scope) return;
    let stopped = false;
    let controller: AbortController | undefined;
    const runtimeCurrent = authService.captureRuntimeGuard();
    const current = () =>
      !stopped && runtimeCurrent() && cache.getAdmission() === admission;
    const load = async () => {
      controller?.abort();
      const request = new AbortController();
      controller = request;
      try {
        const snapshot = await usageApi.getSnapshot({ signal: request.signal });
        if (current() && !request.signal.aborted)
          setResult({ admission, revision, current, snapshot });
      } catch {
        if (current() && !request.signal.aborted)
          setResult({ admission, revision, current, snapshot: null });
      }
    };
    void load();
    // Metadata only. A reset or operator switch never retries generation.
    const timer = setInterval(() => void load(), 30_000);
    const unsubscribe = cache.subscribe(() => {
      if (cache.getAdmission() !== admission) controller?.abort();
    });
    return () => {
      stopped = true;
      controller?.abort();
      clearInterval(timer);
      unsubscribe();
    };
  }, [admission, cache, revision]);

  const current =
    result?.admission === admission &&
    result.revision === revision &&
    result.current();
  const snapshot = current ? result.snapshot : null;
  const value = useMemo<UsageCapabilities>(
    () => ({
      snapshot,
      status:
        !admission.scope || (current && !snapshot)
          ? "error"
          : snapshot
            ? "ready"
            : "loading",
      isEnabled: (feature) =>
        snapshot?.enforcement === "self_hosted" ||
        Boolean(
          snapshot?.features.find((item) => item.id === feature)?.enabled,
        ),
      canGenerate: (feature) =>
        snapshot?.enforcement === "self_hosted" ||
        Boolean(
          snapshot?.features.find((item) => item.id === feature)?.available &&
          !(
            blocked?.admission === admission &&
            blocked.features.includes(feature)
          ),
        ),
      refresh,
      reportFailure,
    }),
    [admission, blocked, current, refresh, reportFailure, snapshot],
  );
  return (
    <UsageContext.Provider value={value}>{children}</UsageContext.Provider>
  );
}

export function useUsageCapabilities() {
  return useContext(UsageContext);
}
