import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  DeviceCatalog,
  LocalDictionaryErrorCode,
  LocalDictionaryPort,
  LocalDictionaryRequest,
} from "../localDictionaries/types";
import {
  LocalDictionaryReadError,
  readDeviceCatalog,
  requestLocalDictionary,
} from "../localDictionaries/reader";

export { useDictionaryResourceAssignments } from "./useDictionaryResourceAssignments";

type PendingChange = { request: LocalDictionaryRequest };
type CatalogOwner = {
  port: LocalDictionaryPort;
  retired: boolean;
  job?: string;
  queue: Promise<unknown>;
  readVersion: number;
  publishedVersion: number;
};

/** Project queued choices without replacing native status or source identity. */
function projectChanges(catalog: DeviceCatalog, changes: PendingChange[]) {
  return changes.reduce((next, { request }) => {
    switch (request.operation) {
      case "enabled":
      case "theme":
        return {
          ...next,
          sources: next.sources.map((source) =>
            source.installationId !== request.installationId
              ? source
              : request.operation === "enabled"
                ? { ...source, enabled: request.enabled }
                : { ...source, themeMode: request.themeMode },
          ),
        };
      case "order":
        return {
          ...next,
          sources: next.sources.map((source) => {
            const order = request.installationIds.indexOf(
              source.installationId,
            );
            return order < 0 || order === source.order
              ? source
              : { ...source, order };
          }),
        };
      default:
        return next;
    }
  }, catalog);
}

/** Device-profile settings, deliberately outside account-synced settings/cache. */
export function useDeviceDictionaryCatalog(port?: LocalDictionaryPort) {
  const [catalog, setCatalog] = useState<DeviceCatalog>();
  const [changes, setChanges] = useState<PendingChange[]>([]);
  const [job, setJob] = useState<{
    id: string;
    usesFolderPicker: boolean;
  }>();
  const [code, setCode] = useState<LocalDictionaryErrorCode>();
  const owner = useRef<CatalogOwner | undefined>(undefined);
  useEffect(() => {
    setCatalog(undefined);
    setChanges([]);
    setJob(undefined);
    setCode(undefined);
    if (!port) return;
    const current: CatalogOwner = {
      port,
      retired: false,
      queue: Promise.resolve(),
      readVersion: 0,
      publishedVersion: 0,
    };
    owner.current = current;
    let loading = false;
    let dirty = false;
    const refresh = () => {
      if (current.retired) return;
      if (loading) {
        dirty = true;
        return;
      }
      loading = true;
      const version = ++current.readVersion;
      void readDeviceCatalog(port)
        .then((next) => {
          if (!current.retired && version > current.publishedVersion) {
            current.publishedVersion = version;
            setCatalog(next);
          }
        })
        .catch((error) => {
          if (!current.retired && version > current.publishedVersion)
            setCode(
              error instanceof LocalDictionaryReadError
                ? error.code
                : "read-failed",
            );
        })
        .finally(() => {
          loading = false;
          if (dirty) {
            dirty = false;
            refresh();
          }
        });
    };
    const unsubscribe = port.subscribe(refresh);
    refresh();
    return () => {
      current.retired = true;
      unsubscribe();
      if (current.job)
        void port
          .request({ operation: "cancel", requestId: current.job })
          .catch(() => undefined);
      if (owner.current === current) owner.current = undefined;
    };
  }, [port]);
  const perform = useCallback(
    (
      request: LocalDictionaryRequest,
      onComplete?: (catalog: DeviceCatalog) => void,
    ) => {
      const current = owner.current;
      if (!current || current.retired) return Promise.resolve(false);
      const change = { request };
      setChanges((pending) => [...pending, change]);
      const run = async () => {
        if (current.retired) return false;
        // Only real scanning/preparation jobs own page progress and cancellation.
        current.job = "requestId" in request ? request.requestId : undefined;
        setJob(
          current.job
            ? {
                id: current.job,
                usesFolderPicker:
                  request.operation === "link" ||
                  request.operation === "reconnect",
              }
            : undefined,
        );
        setCode(undefined);
        try {
          const result = await requestLocalDictionary<DeviceCatalog | null>(
            current.port,
            request,
          );
          if (current.retired) return false;
          const version = ++current.readVersion;
          const next = await readDeviceCatalog(current.port);
          if (!current.retired && version > current.publishedVersion) {
            current.publishedVersion = version;
            setCatalog(next);
          }
          if (current.retired) return false;
          onComplete?.(
            result && result.operation?.requestId === current.job
              ? result
              : next,
          );
          return true;
        } catch (error) {
          if (!current.retired)
            setCode(
              error instanceof LocalDictionaryReadError
                ? error.code
                : "read-failed",
            );
          return false;
        } finally {
          current.job = undefined;
          if (!current.retired) {
            setJob(undefined);
            setChanges((pending) => pending.filter((item) => item !== change));
          }
        }
      };
      // Rapid taps are saved in order instead of being silently dropped while a
      // previous native mutation is finishing. Failed choices roll back on read.
      const result = current.queue.then(run);
      current.queue = result;
      return result;
    },
    [],
  );
  const cancel = useCallback(() => {
    const current = owner.current;
    if (current?.job)
      void current.port
        .request({ operation: "cancel", requestId: current.job })
        .catch(() => undefined);
  }, []);
  const displayCatalog = useMemo(
    () => (catalog ? projectChanges(catalog, changes) : undefined),
    [catalog, changes],
  );
  return {
    data: {
      catalog: displayCatalog,
      busy: Boolean(job),
      pickingFolder:
        job?.usesFolderPicker === true &&
        catalog?.operation?.requestId !== job.id,
      saving: changes.length > 0,
      code,
      supported: Boolean(port) && catalog?.supported !== false,
    },
    actions: { perform, cancel },
  };
}
