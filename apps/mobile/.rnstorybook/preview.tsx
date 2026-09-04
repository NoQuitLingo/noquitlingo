import type { ComponentType } from "react";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { resolveThemeId } from "@lumoralingo/shared/theme";

import { MobileThemeScope } from "../src/theme";

type MobileStoryContext = {
  parameters?: {
    theme?: unknown;
  };
};

const preview = {
  decorators: [
    (Story: ComponentType, context: MobileStoryContext) => {
      const theme = resolveThemeId(context.parameters?.theme);

      return (
        <GestureHandlerRootView style={{ flex: 1 }}>
          <SafeAreaProvider>
            <MobileThemeScope theme={theme} style={{ flex: 1, padding: 16 }}>
              <Story />
            </MobileThemeScope>
          </SafeAreaProvider>
        </GestureHandlerRootView>
      );
    },
  ],
};

export default preview;
