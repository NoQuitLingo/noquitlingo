import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { authService } from "@noquitlingo/api";
import { localInputDigest } from "../localData/identity";

/** A deterministic UUIDv8 lets the existing evidence owner deduplicate a
 * response across presentation retries/remounts. No content or journal is kept. */
export function disclosureEventId(identity: string): string {
  const hex = localInputDigest(["help-disclosure-v1", identity]);
  const variant = ((parseInt(hex[16], 16) & 3) | 8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** A presentation fence, not a second evidence owner. A caller provides the
 * durable admission; content stays hidden until that admission succeeds. */
export function useHelpDisclosure({
  identity,
  available = false,
  onExpose,
}: {
  /** Exact attempt/selection plus document revision or generation identity.
   * Missing response identity must not authorize Review content. */
  identity: string | null;
  available?: boolean;
  onExpose?: (eventId: string) => Promise<boolean>;
}) {
  const enabled = Boolean(onExpose);
  const slot = useMemo(
    () => ({
      eventId:
        enabled && identity !== null ? disclosureEventId(identity) : null,
      guard: enabled ? authService.captureLocalAdmissionGuard() : () => true,
      accepted: false,
      failed: false,
      promise: null as Promise<boolean> | null,
    }),
    [identity, enabled],
  );
  const current = useRef<typeof slot | null>(slot);
  const callback = useRef(onExpose);
  const [, render] = useState(0);
  useLayoutEffect(() => {
    callback.current = onExpose;
  }, [onExpose]);
  useLayoutEffect(() => {
    current.current = slot;
    return () => {
      if (current.current === slot) current.current = null;
    };
  }, [slot]);
  const isCurrent = useCallback(
    () => current.current === slot && slot.guard(),
    [slot],
  );
  const admit = useCallback((): Promise<boolean> => {
    if (!enabled) return Promise.resolve(true);
    if (current.current !== slot || !slot.guard() || !slot.eventId)
      return Promise.resolve(false);
    if (slot.accepted) return Promise.resolve(true);
    if (slot.promise) return slot.promise;
    const expose = callback.current;
    const eventId = slot.eventId;
    slot.failed = false;
    const active = () => current.current === slot && slot.guard();
    // Claim evidence synchronously so Complete cannot overtake this reveal.
    // Capture the callback before yielding; never rebind an inflight admission.
    let result: Promise<boolean> | undefined;
    try {
      result = expose?.(eventId);
    } catch {
      result = Promise.resolve(false);
    }
    slot.promise = Promise.resolve(result)
      .then(
        (ok) => {
          if (!active()) return false;
          slot.accepted = ok === true;
          slot.failed = !slot.accepted;
          return slot.accepted;
        },
        () => {
          if (active()) slot.failed = true;
          return false;
        },
      )
      .finally(() => {
        slot.promise = null;
        if (active()) render((value) => value + 1);
      });
    render((value) => value + 1);
    return slot.promise;
  }, [enabled, slot]);
  useLayoutEffect(() => {
    if (available && enabled && !slot.accepted && !slot.failed) void admit();
  }, [admit, available, enabled, slot]);
  return {
    allowed: !enabled || (slot.accepted && slot.guard()),
    failed: enabled && slot.failed,
    pending: enabled && Boolean(slot.promise),
    admit,
    isCurrent,
  };
}
