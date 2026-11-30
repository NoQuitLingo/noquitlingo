import { createContext, useContext, type ReactNode } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";

const WindowBottomInset = createContext<number | null>(null);

/** Root window inset, before native tabs add their own bar to the safe area. */
export function MobileWindowInsetProvider({
  children,
}: {
  children: ReactNode;
}) {
  const { bottom } = useSafeAreaInsets();
  return (
    <WindowBottomInset.Provider value={bottom}>
      {children}
    </WindowBottomInset.Provider>
  );
}

export function useMobileWindowBottomInset(): number {
  const windowBottom = useContext(WindowBottomInset);
  const localInsets = useSafeAreaInsets();
  return windowBottom ?? localInsets.bottom;
}
