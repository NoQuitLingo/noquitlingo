import { useEffect, useRef, useState, type ReactNode } from "react";
import { Platform } from "react-native";
import { useIsFocused, usePathname } from "expo-router";
import { Freeze } from "react-freeze";
import { ScreenContentActivityContext } from "./ScreenContentActivityContext";

/** Keep account/security owners above this boundary and key it by admission epoch. */
export function FocusedScreenContent({ children }: { children: ReactNode }) {
  const focused = useIsFocused();
  const pathname = usePathname();
  const isPlayer = pathname.startsWith("/podcast/player");
  const isIosSettings =
    Platform.OS === "ios" &&
    (pathname === "/settings" || pathname.startsWith("/settings/"));
  const revealsReturnPage = isPlayer || isIosSettings;
  const lastFocusedPath = useRef<string | null>(focused ? pathname : null);
  useEffect(() => {
    if (focused && (!revealsReturnPage || lastFocusedPath.current === null))
      lastFocusedPath.current = pathname;
    else if (
      !focused &&
      !revealsReturnPage &&
      pathname !== lastFocusedPath.current
    )
      lastFocusedPath.current = null;
  }, [focused, revealsReturnPage, pathname]);
  // Focus changes before the global route. Keep the outgoing page's image
  // owners alive while it remains the destination revealed by a return gesture.
  const keepReturnVisible =
    lastFocusedPath.current !== null &&
    (pathname === lastFocusedPath.current || revealsReturnPage);
  const active = focused || keepReturnVisible;
  const [frozen, setFrozen] = useState(!active);
  const hasPresented = useRef(active);
  if (active) hasPresented.current = true;
  // UIKit reveals the retained destination before focus changes during an edge
  // swipe. Suspense hides native views, so keep a presented iOS page painted.
  // A new admission must still wait for focus before mounting hidden content.
  const retainNativeView = Platform.OS === "ios" && hasPresented.current;

  useEffect(() => {
    // Defer from actual visibility, not focus alone: the global route may move
    // after blur. Consumers must see inactive once before the subtree freezes.
    const timer = setTimeout(() => setFrozen(!active), 0);
    return () => clearTimeout(timer);
  }, [active]);

  return (
    <ScreenContentActivityContext.Provider value={active}>
      <Freeze freeze={!active && frozen && !retainNativeView}>
        {children}
      </Freeze>
    </ScreenContentActivityContext.Provider>
  );
}
