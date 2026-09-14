import { useCallback, useState } from "react";

/** Keep a preview and its action together until the next image is painted.
 * Renderers must keep both keyed layers mounted during the handoff. A scope
 * change retires the old preview immediately, even if the next image is cold. */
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
  });
  let state = stored;
  if (
    stored.requested !== value ||
    stored.scope !== scope ||
    stored.requestedIdentity !== identity
  ) {
    const replace = stored.scope !== scope || stored.shownIdentity === identity;
    state = {
      scope,
      requested: value,
      requestedIdentity: identity,
      shown: replace ? value : stored.shown,
      shownIdentity: replace ? identity : stored.shownIdentity,
    };
    setStored(state);
  }
  const ready = useCallback(
    () =>
      setStored((current) =>
        current.scope === scope &&
        current.requestedIdentity === identity &&
        current.shownIdentity !== identity
          ? { ...current, shown: current.requested, shownIdentity: identity }
          : current,
      ),
    [identity, scope],
  );
  return {
    data: {
      shown: state.shown,
      shownIdentity: state.shownIdentity,
      pending: state.shownIdentity === identity ? null : value,
    },
    actions: { ready },
  };
}
