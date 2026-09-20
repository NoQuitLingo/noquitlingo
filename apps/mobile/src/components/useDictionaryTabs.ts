import { useCallback, useMemo, useState } from "react";

const MAX_RETAINED_TABS = 3;

/** Lookup-local LRU. The modal's keyed content owns the lookup/account lifetime. */
export function useDictionaryTabs(validTabs: string[]) {
  const [state, setState] = useState(() => ({
    active: validTabs[0],
    retained: [validTabs[0]],
    requestedUsages: false,
  }));
  const active = validTabs.includes(state.active) ? state.active : validTabs[0];
  const retained = useMemo(
    () =>
      [
        ...state.retained.filter(
          (tab) => validTabs.includes(tab) && tab !== active,
        ),
        active,
      ].slice(-MAX_RETAINED_TABS),
    [active, state.retained, validTabs],
  );
  // Reconcile before children commit so removed sources cannot retain old bodies.
  if (
    active !== state.active ||
    retained.length !== state.retained.length ||
    retained.some((tab, index) => tab !== state.retained[index])
  ) {
    setState({ ...state, active, retained });
  }
  const select = useCallback(
    (tab: string) => {
      if (!validTabs.includes(tab)) return;
      setState((current) => ({
        active: tab,
        retained: [...current.retained.filter((key) => key !== tab), tab].slice(
          -MAX_RETAINED_TABS,
        ),
        requestedUsages: current.requestedUsages || tab === "USAGES",
      }));
    },
    [validTabs],
  );
  return {
    activeTab: active,
    retainedTabs: retained,
    hasRequestedUsages: state.requestedUsages,
    selectTab: select,
  };
}
