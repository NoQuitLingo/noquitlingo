import { useCallback, useState } from "react";

/** Stage a loaded preview, then let the renderer finish its animated handoff.
 * Keep both keyed layers mounted until complete(), including for reduced motion.
 * During a fade only the latest request is queued, bounding display to two layers.
 * A scope change retires all old previews immediately, even if the next is cold. */
export function useStagedPreview<T>(
  value: T,
  identity: string,
  scope: string | null,
) {
  const [stored, setStored] = useState({
    scope,
    requested: value,
    requestedIdentity: identity,
    shown: value,
    shownIdentity: identity,
    shownReady: false,
    incoming: null as { value: T; identity: string } | null,
  });
  let state = stored;
  if (
    stored.requested !== value ||
    stored.scope !== scope ||
    stored.requestedIdentity !== identity
  ) {
    const scopeChanged = stored.scope !== scope;
    const replace =
      scopeChanged || (!stored.incoming && stored.shownIdentity === identity);
    state = {
      scope,
      requested: value,
      requestedIdentity: identity,
      shown: replace ? value : stored.shown,
      shownIdentity: replace ? identity : stored.shownIdentity,
      shownReady: scopeChanged ? false : stored.shownReady,
      incoming: scopeChanged ? null : stored.incoming,
    };
    setStored(state);
  }
  const shownIdentity = state.shownIdentity;
  const shownReady = useCallback(
    () =>
      setStored((current) =>
        current.scope === scope &&
        current.shownIdentity === shownIdentity &&
        !current.shownReady
          ? { ...current, shownReady: true }
          : current,
      ),
    [scope, shownIdentity],
  );
  const pendingIdentity = state.incoming?.identity ?? identity;
  const ready = useCallback(
    () =>
      setStored((current) =>
        current.scope === scope &&
        !current.incoming &&
        current.requestedIdentity === pendingIdentity &&
        current.shownIdentity !== pendingIdentity
          ? {
              ...current,
              incoming: {
                value: current.requested,
                identity: pendingIdentity,
              },
            }
          : current,
      ),
    [pendingIdentity, scope],
  );
  const incoming = state.incoming;
  const complete = useCallback(
    () =>
      setStored((current) =>
        incoming && current.scope === scope && current.incoming === incoming
          ? {
              ...current,
              shown:
                current.requestedIdentity === incoming.identity
                  ? current.requested
                  : incoming.value,
              shownIdentity: incoming.identity,
              shownReady: true,
              // A shuffle can select the outgoing card again. Its keyed image
              // is still mounted, so it will not emit another load/display event.
              incoming:
                current.requestedIdentity === current.shownIdentity &&
                current.shownReady
                  ? {
                      value: current.requested,
                      identity: current.requestedIdentity,
                    }
                  : null,
            }
          : current,
      ),
    [incoming, scope],
  );
  return {
    data: {
      shown: state.shown,
      shownIdentity: state.shownIdentity,
      pending:
        incoming?.value ?? (state.shownIdentity === identity ? null : value),
      transitioning: incoming !== null,
    },
    actions: { ready, shownReady, complete },
  };
}
