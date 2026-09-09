import { useCallback, useEffect, useState } from "react";
import { focusManager, onlineManager } from "@tanstack/react-query";
import type { ClientReadCache } from "../clientCache/clientReadCache";

/** Existing OCR readers own their visible/polling state. This small observer
 * supplies refresh triggers without a second persister or polling owner. */
export function useOcrReadRefresh(
  cache: ClientReadCache,
  identity: string | null,
  enabled = true,
): { version: number; refresh: () => void } {
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((value) => value + 1), []);
  useEffect(() => {
    const scope = cache.getScope();
    if (!enabled || !identity || !scope) return;
    let retired = false;
    let queued = false;
    const refresh = () => {
      if (
        retired ||
        queued ||
        !focusManager.isFocused() ||
        !onlineManager.isOnline()
      )
        return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (!retired && cache.getScope() === scope)
          setVersion((value) => value + 1);
      });
    };
    const unsubscribe = cache.subscribe((change) => {
      if (change.kind === "scope") {
        retired = true;
        return;
      }
      if (
        change.scope !== scope ||
        (change.domains && !change.domains.includes("ocr-result"))
      )
        return;
      if (change.kind === "denied") {
        retired = true;
        return;
      }
      refresh();
    });
    const unfocus = focusManager.subscribe((focused) => {
      if (focused) refresh();
    });
    const unonline = onlineManager.subscribe((online) => {
      if (online) refresh();
    });
    return () => {
      retired = true;
      unsubscribe();
      unfocus();
      unonline();
    };
  }, [cache, identity, enabled]);
  return { version, refresh };
}
