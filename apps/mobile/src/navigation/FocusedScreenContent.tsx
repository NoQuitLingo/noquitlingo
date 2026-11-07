import { useEffect, useRef, useState, type ReactNode } from "react";
import { useIsFocused, usePathname } from "expo-router";
import { Freeze } from "react-freeze";
import { ScreenContentActivityContext } from "./ScreenContentActivityContext";

/** Keep account/security owners above this boundary and key it by admission epoch. */
export function FocusedScreenContent({ children }: { children: ReactNode }) {
  const focused = useIsFocused();
  const pathname = usePathname();
  const isPlayer = pathname.startsWith("/podcast/player");
  const lastFocusedPath = useRef<string | null>(focused ? pathname : null);
  useEffect(() => {
    if (focused && !isPlayer) lastFocusedPath.current = pathname;
    else if (!focused && !isPlayer && pathname !== lastFocusedPath.current)
      lastFocusedPath.current = null;
  }, [focused, isPlayer, pathname]);
  // Focus changes before the global route. Do not blank the outgoing page in
  // that gap; keep only the actual return page painted beneath the player.
  const keepReturnVisible =
    lastFocusedPath.current !== null &&
    (pathname === lastFocusedPath.current || isPlayer);
  const active = focused || keepReturnVisible;
  const [frozen, setFrozen] = useState(!active);

  useEffect(() => {
    // Defer from actual visibility, not focus alone: the global route may move
    // after blur. Consumers must see inactive once before the subtree freezes.
    const timer = setTimeout(() => setFrozen(!active), 0);
    return () => clearTimeout(timer);
  }, [active]);

  return (
    <ScreenContentActivityContext.Provider value={active}>
      <Freeze freeze={!active && frozen}>{children}</Freeze>
    </ScreenContentActivityContext.Provider>
  );
}
