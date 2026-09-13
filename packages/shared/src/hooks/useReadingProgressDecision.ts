import { useCallback, useEffect, useRef, useState } from "react";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import { CacheReadError } from "../clientCache/errors";
import type { ReadingProgressDecisionHandle } from "../utils/readingProgressPreparation";

/** Shared lifecycle only. Web and native render their own accessible controls. */
export function useReadingProgressDecision(
  conflict: ReadingProgressDecisionHandle,
  cache: ClientReadCache,
  onResolved: () => void | Promise<unknown>,
) {
  const owner = useRef({
    conflict,
    controller: null as AbortController | null,
  });
  if (owner.current.conflict !== conflict)
    owner.current = { conflict, controller: null };
  const activeOwner = owner.current;
  const [status, setStatus] = useState({
    owner: activeOwner,
    busy: false,
    failed: false,
  });
  useEffect(
    () => () => {
      activeOwner.controller?.abort();
    },
    [activeOwner],
  );
  const choose = useCallback(
    async (choice: "remote" | number) => {
      if (
        activeOwner !== owner.current ||
        activeOwner.controller ||
        !conflict.isCurrent()
      )
        return;
      const controller = new AbortController();
      activeOwner.controller = controller;
      const current = () =>
        owner.current === activeOwner &&
        !controller.signal.aborted &&
        conflict.isCurrent();
      setStatus({ owner: activeOwner, busy: true, failed: false });
      try {
        await conflict.choose(choice, controller.signal);
        if (current()) await onResolved();
      } catch (error) {
        if (!current()) return;
        if (
          error instanceof CacheReadError &&
          (error.code === "unauthorized" ||
            error.code === "forbidden" ||
            error.code === "not-found")
        )
          await cache.invalidateScope(
            conflict.scope,
            ["reading-core"],
            error.code,
          );
        if (current())
          setStatus({ owner: activeOwner, busy: false, failed: true });
      } finally {
        activeOwner.controller = null;
        if (current()) setStatus((previous) => ({ ...previous, busy: false }));
      }
    },
    [activeOwner, cache, conflict, onResolved],
  );
  return {
    data: {
      busy: status.owner === activeOwner && status.busy,
      failed: status.owner === activeOwner && status.failed,
    },
    actions: { choose },
  };
}
