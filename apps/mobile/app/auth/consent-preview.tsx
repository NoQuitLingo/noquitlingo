import { Redirect, useLocalSearchParams } from "expo-router";
import type { ComponentType } from "react";
import {
  isExplanationLocale,
  type ExplanationLocale,
} from "@lumoralingo/shared";

declare const require: (path: string) => {
  default: ComponentType<{ sampleExplanationLocale: ExplanationLocale | null }>;
};

export default function ConsentPreviewRoute() {
  const { sampleExplanationLocale } = useLocalSearchParams<{
    sampleExplanationLocale?: string;
  }>();
  if (!__DEV__ || process.env.EXPO_PUBLIC_CONSENT_STEP_THREE_PREVIEW !== "1") {
    return <Redirect href="/auth/login" />;
  }

  const ConsentStepThreePreview =
    require("../../src/storybook/prototypes/ConsentStepThreePreview").default;

  // A dev link can show another language without saving a preference.
  return (
    <ConsentStepThreePreview
      sampleExplanationLocale={
        isExplanationLocale(sampleExplanationLocale)
          ? sampleExplanationLocale
          : null
      }
    />
  );
}
