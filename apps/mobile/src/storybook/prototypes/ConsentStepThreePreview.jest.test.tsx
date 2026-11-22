import { render, screen, fireEvent } from "@testing-library/react-native";

import ConsentPreviewRoute from "../../../app/auth/consent-preview";
import {
  AiConsentOptions,
  type ConsentOption,
} from "../../features/ai-consent/AiConsentOptions";
import { ExpoSettingsSwitch } from "../../features/settings/ExpoSettingsControls";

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
jest.mock("../../features/ai-consent/ConsentDictationDemo", () => ({
  ConsentDictationDemo: ({ children }: { children: React.ReactNode }) =>
    children,
}));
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
  ExpoSettingsSwitch: jest.fn(({ label, value, disabled }) => {
    const { Switch } = require("react-native");
    return (
      <Switch
        accessibilityRole="switch"
        accessibilityLabel={label}
        accessibilityState={{ checked: value, disabled }}
        disabled={disabled}
        value={value}
      />
    );
  }),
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
  expect(screen.queryByText("Try a sample")).toBeNull();
  await fireEvent.press(button("Back to features"));

  expect(screen.getByText("Viewed")).toBeVisible();
  expect(screen.getByText(disclosure)).toBeVisible();
  expect(clipSwitch()).not.toBeChecked();
  expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();

  const chevron = (expanded: boolean) =>
    screen.getByRole("button", { name: /^Podcast Clips.*shared/, expanded });
  await fireEvent.press(chevron(true));
  expect(screen.queryByText(disclosure)).toBeNull();
  expect(
    screen.getByRole("header", { name: "More ways to learn" }),
  ).toBeVisible();
  await fireEvent.press(chevron(false));
  expect(screen.getByText(disclosure)).toBeVisible();
  await fireEvent.press(chevron(true));
  await fireEvent.press(clipSwitch());
  expect(screen.getByText(disclosure)).toBeVisible();
  expect(clipSwitch()).not.toBeChecked();

  await fireEvent.press(clipSwitch());
  await fireEvent.press(button("Continue"));
  await fireEvent.press(button("AI permissions"));
  expect(clipSwitch()).toBeChecked();
  expect(
    screen.getByRole("switch", { name: "Explain a phrase" }),
  ).not.toBeChecked();

  await fireEvent.press(clipSwitch());
  expect(clipSwitch()).not.toBeChecked();
  expect(screen.getByRole("header", { name: "AI permissions" })).toBeVisible();
});

it("offers Dictation as an independent fourth choice and discloses both speech routes before enabling", async () => {
  jest.replaceProperty(devGlobals, "__DEV__", true);
  jest.replaceProperty(process, "env", {
    ...process.env,
    EXPO_PUBLIC_CONSENT_STEP_THREE_PREVIEW: "1",
  });
  await render(<ConsentPreviewRoute />);
  const dictation = () => screen.getByRole("switch", { name: /^Dictation/ });
  expect(screen.getAllByRole("switch")).toHaveLength(4);
  expect(dictation()).not.toBeChecked();

  await fireEvent.press(dictation());
  await fireEvent.press(
    screen.getByRole("button", { name: "Back to features" }),
  );
  const disclosure = screen.getByTestId("ai-consent-sharing-dictation");
  expect(disclosure).toHaveTextContent(/Apple may process it online/);
  expect(disclosure).toHaveTextContent(
    /Android, LumoraLingo sends it to Alibaba Cloud/,
  );
  expect(dictation()).not.toBeChecked();

  await fireEvent.press(dictation());
  expect(dictation()).toBeChecked();
  expect(
    screen.getByRole("switch", { name: "Explain a phrase" }),
  ).not.toBeChecked();
});

it("blocks any second switch press during a save without dimming the native indicators", async () => {
  const features = [
    { id: "phrase", title: "Explain a phrase" },
    { id: "library", title: "Organize your library" },
  ] as const;
  const options: ConsentOption[] = features.map((feature) => ({
    ...feature,
    enabled: true,
    version: "v1",
    summary: "Summary",
    disclosure: "Disclosure",
  }));
  const onChange = jest.fn();
  const nativeSwitch = jest.mocked(ExpoSettingsSwitch);
  const list = (pending: boolean) => (
    <AiConsentOptions
      navigation={{ back: jest.fn() }}
      options={options}
      onChange={onChange}
      pending={pending}
    />
  );
  const { rerender } = await render(list(false));

  nativeSwitch.mockClear();
  await rerender(list(true));
  expect(
    nativeSwitch.mock.calls.map(([props]) => props.disabled),
  ).not.toContain(true);
  const other = screen.getByRole("switch", { name: "Explain a phrase" });
  expect(other).toBeDisabled();
  expect(other).toBeChecked();
  await fireEvent.press(other);
  expect(onChange).not.toHaveBeenCalled();
});
