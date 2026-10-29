import { useEffect, useRef, useState, type ReactNode } from "react";
import { useIsFocused, usePathname } from "expo-router";
import { Freeze } from "react-freeze";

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
  const [frozen, setFrozen] = useState(!focused);

  useEffect(() => {
    // Like native screens' delayed freeze, allow blur callbacks and their final
    // visibility update to commit before pausing retained view subscriptions.
    const timer = setTimeout(() => setFrozen(!focused), 0);
    return () => clearTimeout(timer);
  }, [focused]);

  return (
    <Freeze freeze={!focused && frozen && !keepReturnVisible}>
      {children}
    </Freeze>
  );
}
