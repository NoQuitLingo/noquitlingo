import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useMobileTheme } from "../theme/mobileThemeContext";

type MobileTabScreenProps = {
  children: ReactNode;
  testID?: string;
};

export function MobileTabScreen({ children, testID }: MobileTabScreenProps) {
  const { top, right, left } = useSafeAreaInsets();
  const { surfaces } = useMobileTheme();

  // Native SafeAreaView starts with zero insets on a newly mounted Android tab.
  // Use the ready provider's insets in the first commit instead of correcting
  // the layout after attachment. The floating tab bar owns the bottom edge.
  return (
    <View
      testID={testID}
      style={[
        styles.root,
        surfaces.page,
        { paddingTop: top, paddingRight: right, paddingLeft: left },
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
