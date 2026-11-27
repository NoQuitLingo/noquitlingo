import { useCallback, useMemo, useState } from "react";

const MAX_RETAINED_TABS = 3;

/** Lookup-local LRU. The modal's keyed content owns the lookup/account lifetime. */
export function useDictionaryTabs(validTabs: string[]) {
  const [state, setState] = useState(() => ({
    selected: null as string | null,
    retained: [validTabs[0]],
  }));
  const selected =
    state.selected && validTabs.includes(state.selected)
      ? state.selected
      : null;
  // Until the learner picks a tab, follow the first available result. A late
  // Usages response can supersede empty History without overriding a tap.
  const active = selected ?? validTabs[0];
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
    selected !== state.selected ||
    retained.length !== state.retained.length ||
    retained.some((tab, index) => tab !== state.retained[index])
  ) {
    setState({ selected, retained });
  }
  const select = useCallback(
    (tab: string) => {
      if (!validTabs.includes(tab)) return;
      setState((current) => ({
        selected: tab,
        retained: [...current.retained.filter((key) => key !== tab), tab].slice(
          -MAX_RETAINED_TABS,
        ),
      }));
    },
    [validTabs],
  );
  return {
    activeTab: active,
    retainedTabs: retained,
    selectTab: select,
  };
}
