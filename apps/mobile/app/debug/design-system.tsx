import { Redirect } from "expo-router";
import type { ComponentType } from "react";

declare const require: (path: string) => { default: ComponentType };

const isStorybookRuntimeEnabled =
  __DEV__ && process.env.EXPO_PUBLIC_STORYBOOK_ENABLED === "true";

export default function DesignSystemStorybookRoute() {
  if (!isStorybookRuntimeEnabled) {
    return <Redirect href="/(tabs)/settings" />;
  }

  const StorybookUIRoot = require("../../.rnstorybook").default;
  return <StorybookUIRoot />;
}
