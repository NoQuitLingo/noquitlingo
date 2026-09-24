import { useEffect, useRef, useState } from "react";

export type ImageRequestAdmission = (
  signal: AbortSignal,
) => Promise<() => void>;

/** Gate only browser network sources, never mounted local/warm file leases.
 * Fetch transport takes its own slot before this fallback can be displayed. */
export function useImageRequestAdmission(
  uri: string | null,
  admit?: ImageRequestAdmission,
) {
  const needsSlot =
    !!admit && !!uri && !/^(blob:|data:|lumoralingo-cover:)/i.test(uri);
  const [permit, setPermit] = useState<{
    uri: string;
    admit: ImageRequestAdmission;
    signal: AbortSignal;
  } | null>(null);
  const complete = useRef<() => void>(() => undefined);
  useEffect(() => {
    if (!needsSlot || !uri || !admit) return;
    const controller = new AbortController();
    let release: (() => void) | undefined;
    void admit(controller.signal)
      .then((lease) => {
        if (controller.signal.aborted) {
          lease();
          return;
        }
        release = lease;
        complete.current = lease;
        setPermit({ uri, admit, signal: controller.signal });
      })
      .catch(() => {
        // Admission cancellation has no product error; a new owner may retry.
      });
    return () => {
      controller.abort();
      release?.();
      complete.current = () => undefined;
    };
  }, [uri, admit, needsSlot]);
  return {
    uri:
      !needsSlot ||
      (permit?.uri === uri && permit.admit === admit && !permit.signal.aborted)
        ? uri
        : null,
    complete: () => complete.current(),
  };
}
