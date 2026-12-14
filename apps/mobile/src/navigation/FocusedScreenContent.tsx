import { useEffect, useRef, useState, type ReactNode } from "react";
import { Platform } from "react-native";
import { useIsFocused, usePathname } from "expo-router";
import { Freeze } from "react-freeze";
import { ScreenContentActivityContext } from "./ScreenContentActivityContext";

/** Keep account/security owners above this boundary and key it by admission epoch. */
export function FocusedScreenContent({
  children,
  placeholder,
  retainPresented = false,
}: {
  children: ReactNode;
  placeholder?: ReactNode;
  retainPresented?: boolean;
}) {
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
  // Native navigation can reveal a page before JS focus changes. Suspense
  // hides its native views. Keep paint separate from activity: hidden covers
  // remain cache-only and a new admission still waits for its first focus.
  const retainNativeView =
    hasPresented.current && (Platform.OS === "ios" || retainPresented);

  useEffect(() => {
    // Defer from actual visibility, not focus alone: the global route may move
    // after blur. Consumers must see inactive once before the subtree freezes.
    const timer = setTimeout(() => setFrozen(!active), 0);
    return () => clearTimeout(timer);
  }, [active]);

  return (
    <ScreenContentActivityContext.Provider value={active}>
      <Freeze
        freeze={!active && frozen && !retainNativeView}
        placeholder={Platform.OS === "ios" ? placeholder : null}
      >
        {children}
      </Freeze>
    </ScreenContentActivityContext.Provider>
  );
}
