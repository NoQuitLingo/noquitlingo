import { useEffect, useState, type ReactNode } from "react";
import { useIsFocused } from "expo-router";
import { Freeze } from "react-freeze";

/** Keep account/security owners above this boundary and key it by admission epoch. */
export function FocusedScreenContent({ children }: { children: ReactNode }) {
  const focused = useIsFocused();
  const [frozen, setFrozen] = useState(!focused);

  useEffect(() => {
    // Like native screens' delayed freeze, allow blur callbacks and their final
    // visibility update to commit before pausing retained view subscriptions.
    const timer = setTimeout(() => setFrozen(!focused), 0);
    return () => clearTimeout(timer);
  }, [focused]);

  return <Freeze freeze={!focused && frozen}>{children}</Freeze>;
}
