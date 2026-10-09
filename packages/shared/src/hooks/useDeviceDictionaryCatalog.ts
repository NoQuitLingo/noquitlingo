import { useCallback, useEffect, useRef, useState } from "react";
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

/** Device-profile settings, deliberately outside account-synced settings/cache. */
export function useDeviceDictionaryCatalog(port?: LocalDictionaryPort) {
  const [catalog, setCatalog] = useState<DeviceCatalog>();
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState<LocalDictionaryErrorCode>();
  const owner = useRef<
    { port: LocalDictionaryPort; retired: boolean; job?: string } | undefined
  >(undefined);
  useEffect(() => {
    if (!port) {
      setCatalog(undefined);
      return;
    }
    const current = { port, retired: false } as {
      port: LocalDictionaryPort;
      retired: boolean;
      job?: string;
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
      void readDeviceCatalog(port)
        .then((next) => {
          if (!current.retired) {
            setCatalog(next);
            setCode(undefined);
          }
        })
        .catch((error) => {
          if (!current.retired)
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
      if (current.job && current.job !== "mutation")
        void port
          .request({ operation: "cancel", requestId: current.job })
          .catch(() => undefined);
      if (owner.current === current) owner.current = undefined;
    };
  }, [port]);
  const perform = useCallback(async (request: LocalDictionaryRequest) => {
    const current = owner.current;
    if (!current || current.retired || current.job) return false;
    current.job = "requestId" in request ? request.requestId : "mutation";
    setBusy(true);
    setCode(undefined);
    try {
      await requestLocalDictionary(current.port, request);
      const next = await readDeviceCatalog(current.port);
      if (!current.retired) setCatalog(next);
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
      if (!current.retired) setBusy(false);
    }
  }, []);
  const cancel = useCallback(() => {
    const current = owner.current;
    if (current?.job && current.job !== "mutation")
      void current.port
        .request({ operation: "cancel", requestId: current.job })
        .catch(() => undefined);
  }, []);
  return {
    data: {
      catalog,
      busy,
      code,
      supported: Boolean(port) && catalog?.supported !== false,
      lookupPolicy:
        port && catalog?.supported !== false
          ? (catalog?.policy ?? "local-only")
          : ("selected-online" as const),
    },
    actions: { perform, cancel },
  };
}
