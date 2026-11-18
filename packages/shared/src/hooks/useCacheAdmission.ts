import { useCallback, useSyncExternalStore } from "react";
import {
  INITIAL_CACHE_ADMISSION,
  type CacheAdmission,
} from "../clientCache/admission";

/** One React ownership seam for JSON and media. The immutable snapshot changes
 * only on admission, not on ordinary invalidation or each storage read. */
export function useCacheAdmission(cache: {
  getAdmission(): CacheAdmission;
  subscribe(listener: () => void): () => void;
}) {
  return useSyncExternalStore(
    useCallback((listener) => cache.subscribe(listener), [cache]),
    useCallback(() => cache.getAdmission(), [cache]),
    () => INITIAL_CACHE_ADMISSION,
  );
}
