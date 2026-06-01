import type { ComponentType } from "react";
import { View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { surfaceStyles } from "../src/styles/surfaces";
import { colorTokens } from "../src/styles/tokens";

const preview = {
  decorators: [
    (Story: ComponentType) => (
      <GestureHandlerRootView style={surfaceStyles.appRoot}>
        <SafeAreaProvider>
          <View style={[surfaceStyles.page, { flex: 1, padding: 16 }]}>
            <Story />
          </View>
        </SafeAreaProvider>
      </GestureHandlerRootView>
    ),
  ],
  parameters: {
    backgrounds: {
      options: {
        page: { name: "Page", value: colorTokens.surface.canvas },
        surface: { name: "Surface", value: colorTokens.surface.card },
        elevated: { name: "Elevated", value: colorTokens.surface.raised },
      },
    },
  },
  initialGlobals: {
    backgrounds: { value: "page" },
  },
};

export default preview;
