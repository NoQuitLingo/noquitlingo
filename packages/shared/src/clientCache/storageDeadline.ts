/** Native/IndexedDB operations cannot always be cancelled. Keep the UI wait and
 * the number of still-running operations bounded, even if the driver wedges. */
export const CACHE_STORAGE_DEADLINE_MS = 2_000;

export function createStorageDeadline(
  milliseconds = CACHE_STORAGE_DEADLINE_MS,
) {
  let pending = 0;
  return <T>(
    operation: () => Promise<T>,
    onLate?: (result: T) => void,
  ): Promise<T> => {
    if (pending >= 8)
      return Promise.reject(new Error("Cache storage unavailable"));
    pending++;
    return new Promise<T>((resolve, reject) => {
      let expired = false;
      const timer = setTimeout(() => {
        expired = true;
        reject(new Error("Cache storage unavailable"));
      }, milliseconds);
      Promise.resolve()
        .then(operation)
        .then((value) => {
          if (expired) {
            try {
              onLate?.(value);
            } catch {
              /* Late cleanup is best effort. */
            }
          } else resolve(value);
        }, reject)
        .finally(() => {
          pending--;
          clearTimeout(timer);
        });
    });
  };
}
