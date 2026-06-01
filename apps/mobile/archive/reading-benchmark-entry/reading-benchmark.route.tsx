import React, { Suspense } from "react";
import { ActivityIndicator, View } from "react-native";

import { surfaceStyles } from "../../src/styles/surfaces";

const ReadingBenchmarkScreen = React.lazy(
  () => import("../../src/features/reading/benchmark/ReadingBenchmarkScreen"),
);

export default function ArchivedReadingBenchmarkRoute() {
  return (
    <Suspense
      fallback={
        <View
          className="flex-1 items-center justify-center bg-surface-canvas"
          style={surfaceStyles.page}
        >
          <ActivityIndicator />
        </View>
      }
    >
      <ReadingBenchmarkScreen />
    </Suspense>
  );
}
