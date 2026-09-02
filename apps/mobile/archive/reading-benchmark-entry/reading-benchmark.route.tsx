import React, { Suspense } from "react";
import { ActivityIndicator, View } from "react-native";

import { useMobileTheme } from "../../src/theme/mobileThemeContext";

const ReadingBenchmarkScreen = React.lazy(
  () => import("../../src/features/reading/benchmark/ReadingBenchmarkScreen"),
);

export default function ArchivedReadingBenchmarkRoute() {
  const { surfaces } = useMobileTheme();
  return (
    <Suspense
      fallback={
        <View
          className="flex-1 items-center justify-center bg-surface-canvas"
          style={surfaces.page}
        >
          <ActivityIndicator />
        </View>
      }
    >
      <ReadingBenchmarkScreen />
    </Suspense>
  );
}
