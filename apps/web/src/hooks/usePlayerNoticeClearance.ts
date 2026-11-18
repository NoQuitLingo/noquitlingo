import { useEffect } from "react";

const visiblePlayers = new Set<symbol>();
const property = "--app-player-notice-clearance";

// Both persistent audio surfaces share this slot. Retiring one surface must
// not move notices back over another surface that is still visible.
export function usePlayerNoticeClearance(visible: boolean): void {
  useEffect(() => {
    if (!visible) return;
    const owner = Symbol();
    const root = document.documentElement;
    visiblePlayers.add(owner);
    root.style.setProperty(property, "5rem");
    return () => {
      visiblePlayers.delete(owner);
      if (visiblePlayers.size === 0) root.style.removeProperty(property);
    };
  }, [visible]);
}
