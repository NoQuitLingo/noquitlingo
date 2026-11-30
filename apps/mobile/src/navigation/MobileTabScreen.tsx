import { createContext, useContext, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useMobileTheme } from "../theme/mobileThemeContext";

const MobileTabTopInsetContext = createContext<number | null>(null);

export function MobileTabTopInsetProvider({
  children,
}: {
  children: ReactNode;
}) {
  // Capture the navigator's inset before Expo scopes it per tab. An unvisited
  // iOS tab can report zero until its native view attaches.
  const { top } = useSafeAreaInsets();
  return (
    <MobileTabTopInsetContext.Provider value={top}>
      {children}
    </MobileTabTopInsetContext.Provider>
  );
}

type MobileTabScreenProps = {
  children: ReactNode;
  preferNavigatorTopInset?: boolean;
  testID?: string;
};

export function MobileTabScreen({
  children,
  preferNavigatorTopInset,
  testID,
}: MobileTabScreenProps) {
  const { top, right, left } = useSafeAreaInsets();
  const navigatorTop = useContext(MobileTabTopInsetContext);
  const { surfaces } = useMobileTheme();
  const paddingTop = preferNavigatorTopInset ? (navigatorTop ?? top) : top;

  // Native SafeAreaView starts with zero insets on a newly mounted Android tab.
  // Use the ready provider's insets in the first commit instead of correcting
  // the layout after attachment. The floating tab bar owns the bottom edge.
  return (
    <View
      testID={testID}
      style={[
        styles.root,
        surfaces.page,
        { paddingTop, paddingRight: right, paddingLeft: left },
      ]}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    paddingBottom: 0,
  },
});
