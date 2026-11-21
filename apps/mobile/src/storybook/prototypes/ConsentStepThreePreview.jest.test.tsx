import { render, screen, fireEvent } from "@testing-library/react-native";

import ConsentPreviewRoute from "../../../app/auth/consent-preview";

jest.mock(
  "react-native-safe-area-context",
  () => require("react-native-safe-area-context/jest/mock").default,
);
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({}),
  Redirect: ({ href }: { href: string }) => {
    const { Text } = require("react-native");
    return <Text>{href}</Text>;
  },
}));
// Expo's Babel preset reads EXPO_PUBLIC_* through this module in Jest.
jest.mock("expo/virtual/env", () => ({
  get env() {
    return process.env;
  },
}));
// Exercise the welcome/Settings choices, not the native sample animations.
jest.mock("../../features/ai-consent/ConsentPodcastClipDemo", () => ({
  ConsentPodcastClipDemo: ({ children }: { children: React.ReactNode }) =>
    children,
}));
jest.mock("../../features/ai-consent/ConsentStepThreeDemos", () => ({
  ConsentLibraryDemo: () => null,
  ConsentPhraseDemo: () => null,
}));
jest.mock("../../features/settings/ExpoSettingsControls", () => ({
  ...jest.requireActual("../../features/settings/ExpoSettingsControls"),
  ExpoSettingsSwitch: ({
    label,
    value,
    onValueChange,
  }: {
    label?: string;
    value: boolean;
    onValueChange: (value: boolean) => void;
  }) => {
    const { Switch } = require("react-native");
    return (
      <Switch
        accessibilityRole="switch"
        accessibilityLabel={label}
        accessibilityState={{ checked: value }}
        onValueChange={onValueChange}
        value={value}
      />
    );
  },
}));

const devGlobals = globalThis as typeof globalThis & { __DEV__: boolean };

afterEach(() => jest.restoreAllMocks());

it.each([
  [true, "0"],
  [false, "1"],
])(
  "redirects when the preview is unavailable (dev=%s, flag=%s)",
  async (dev, flag) => {
    jest.replaceProperty(devGlobals, "__DEV__", dev);
    jest.replaceProperty(process, "env", {
      ...process.env,
      EXPO_PUBLIC_CONSENT_STEP_THREE_PREVIEW: flag,
    });

    await render(<ConsentPreviewRoute />);

    expect(screen.getByText("/auth/login")).toBeVisible();
    expect(screen.queryByText("More ways to learn")).toBeNull();
  },
);

it("previews a feature without opting in and carries only an explicit choice into mock Settings", async () => {
  jest.replaceProperty(devGlobals, "__DEV__", true);
  jest.replaceProperty(process, "env", {
    ...process.env,
    EXPO_PUBLIC_CONSENT_STEP_THREE_PREVIEW: "1",
  });
  await render(<ConsentPreviewRoute />);

  const clipSwitch = () =>
    screen.getByRole("switch", { name: /^Podcast Clips/ });
  const button = (name: string) => screen.getByRole("button", { name });
  const disclosure = /We send a short piece of the podcast’s audio/;
  expect(clipSwitch()).not.toBeChecked();
  expect(screen.queryByText(disclosure)).toBeNull();

  await fireEvent.press(clipSwitch());
  expect(screen.getByRole("header", { name: "Podcast Clips" })).toBeVisible();
  await fireEvent.press(button("Back to features"));

  expect(screen.getByText("Viewed")).toBeVisible();
  expect(screen.getByText(disclosure)).toBeVisible();
  expect(clipSwitch()).not.toBeChecked();
  expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();

  await fireEvent(clipSwitch(), "valueChange", true);
  await fireEvent.press(button("Continue"));
  await fireEvent.press(button("AI permissions"));
  expect(clipSwitch()).toBeChecked();
  expect(
    screen.getByRole("switch", { name: "Explain a phrase" }),
  ).not.toBeChecked();

  await fireEvent(clipSwitch(), "valueChange", false);
  expect(clipSwitch()).not.toBeChecked();
  expect(screen.getByRole("header", { name: "AI permissions" })).toBeVisible();
});
