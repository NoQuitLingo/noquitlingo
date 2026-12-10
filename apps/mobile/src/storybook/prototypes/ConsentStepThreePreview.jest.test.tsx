import { render, screen, fireEvent } from "@testing-library/react-native";
import { Platform, StyleSheet } from "react-native";

import ConsentPreviewRoute from "../../../app/auth/consent-preview";
import { AiConsentScreen } from "../../features/ai-consent/AiConsentScreen";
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
  ConsentDictationDemo: () => null,
}));
jest.mock("../../features/ai-consent/ConsentPodcastClipDemo", () => ({
  ConsentPodcastClipDemo: () => null,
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
    expect(
      screen.queryByText("Choose which AI features to turn on"),
    ).toBeNull();
  },
);

function renderPreview() {
  jest.replaceProperty(devGlobals, "__DEV__", true);
  jest.replaceProperty(process, "env", {
    ...process.env,
    EXPO_PUBLIC_CONSENT_STEP_THREE_PREVIEW: "1",
  });
  return render(<ConsentPreviewRoute />);
}

const clipSwitch = () => screen.getByRole("switch", { name: /^Podcast Clips/ });
const liveCcSwitch = () =>
  screen.getByRole("switch", { name: /^Podcast subtitles/ });
const clipDisclosure = /We send a short piece of the podcast’s audio/;
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const clipDisclosureButton = (expanded: boolean) =>
  screen.getByRole("button", { name: /^Podcast Clips.*shared/, expanded });

it("toggles a feature without opening its demo and carries the choice into mock Settings", async () => {
  await renderPreview();

  expect(clipSwitch()).not.toBeChecked();
  await fireEvent.press(clipSwitch());

  expect(screen.queryByRole("header", { name: "Podcast Clips" })).toBeNull();
  expect(
    screen.getByRole("header", { name: "Choose which AI features to turn on" }),
  ).toBeVisible();
  expect(clipSwitch()).toBeChecked();
  expect(liveCcSwitch()).not.toBeChecked();

  await fireEvent.press(button("Continue"));
  await fireEvent.press(button("AI permissions"));
  expect(clipSwitch()).toBeChecked();
  expect(
    screen.getByRole("switch", { name: /^Explain a phrase/ }),
  ).not.toBeChecked();

  await fireEvent.press(clipDisclosureButton(true));
  await fireEvent.press(clipSwitch());
  expect(clipSwitch()).not.toBeChecked();
  expect(screen.getByRole("header", { name: "AI permissions" })).toBeVisible();
});

it("returns from a preview without showing a Viewed badge or opting in", async () => {
  await renderPreview();
  const openClipExample = "Podcast Clips. Open example";

  await fireEvent.press(clipDisclosureButton(true));
  await fireEvent.press(button(openClipExample));
  expect(screen.getByRole("header", { name: "Podcast Clips" })).toBeVisible();
  await fireEvent.press(button("Back to features"));

  expect(button(openClipExample)).toBeVisible();
  expect(screen.queryByText("Viewed")).toBeNull();
  expect(screen.getByText(clipDisclosure)).toBeVisible();
  expect(clipSwitch()).not.toBeChecked();
  expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
});

it("reopens a hidden sharing disclosure instead of opting in or opening a demo", async () => {
  await renderPreview();

  expect(screen.getByText(clipDisclosure)).toBeVisible();
  await fireEvent.press(clipDisclosureButton(true));
  expect(screen.queryByText(clipDisclosure)).toBeNull();
  await fireEvent.press(clipSwitch());

  expect(screen.getByText(clipDisclosure)).toBeVisible();
  expect(clipSwitch()).not.toBeChecked();
  expect(screen.queryByRole("header", { name: "Podcast Clips" })).toBeNull();
  await fireEvent.press(clipSwitch());
  expect(clipSwitch()).toBeChecked();
});

it("offers Podcast subtitles in the iPhone welcome step and keeps Dictation in Settings", async () => {
  jest.replaceProperty(Platform, "OS", "ios");
  await renderPreview();

  expect(screen.getAllByRole("switch")).toHaveLength(4);
  for (const name of [
    /^Explain a phrase/,
    /^Organize your library/,
    /^Podcast Clips/,
    /^Podcast subtitles/,
  ]) {
    expect(screen.getByRole("switch", { name })).not.toBeChecked();
  }
  expect(screen.queryByRole("switch", { name: /^Dictation/ })).toBeNull();

  await fireEvent.press(button("Skip for now"));
  await fireEvent.press(button("AI permissions"));
  expect(liveCcSwitch()).not.toBeChecked();
  expect(screen.getByRole("switch", { name: /^Dictation/ })).not.toBeChecked();
  expect(screen.getByTestId("ai-consent-sharing-dictation")).toHaveTextContent(
    /Apple may process your audio/,
  );
});

it("shows the unavailable state instead of offering unsupported choices on iPhone", async () => {
  jest.replaceProperty(Platform, "OS", "ios");
  const finish = jest.fn();
  const save = jest.fn();
  await render(
    <AiConsentScreen
      finish={finish}
      consent={{
        data: {
          choices: [
            {
              feature: "dictation",
              enabled: true,
              disclosure_version: "v1",
              recipients: ["Apple"],
            },
          ],
        },
        madeChoice: false,
        pending: false,
        failed: false,
        reload: jest.fn(),
        save,
      }}
    />,
  );

  expect(screen.queryAllByRole("switch")).toHaveLength(0);
  expect(
    screen.getByText("No optional AI features are available on this server."),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
  await fireEvent.press(button("Skip for now"));
  expect(finish).toHaveBeenCalledTimes(1);
  expect(save).not.toHaveBeenCalled();
});

it("places Podcast subtitles after Podcast Clips in Step 3 and opts in to the disclosed choice only", async () => {
  jest.replaceProperty(Platform, "OS", "android");
  const save = jest.fn();
  await render(
    <AiConsentScreen
      finish={jest.fn()}
      consent={{
        data: {
          choices: [
            {
              feature: "clip",
              enabled: false,
              disclosure_version: "clip-v1",
              recipients: ["Alibaba Cloud"],
            },
            {
              feature: "dictation",
              enabled: false,
              disclosure_version: "dictation-v1",
              recipients: ["Apple", "Alibaba Cloud"],
            },
            {
              feature: "live_cc",
              enabled: false,
              disclosure_version: "live-cc-v2",
              recipients: ["iFLYTEK"],
            },
          ],
        },
        madeChoice: false,
        pending: false,
        failed: false,
        reload: jest.fn(),
        save,
      }}
    />,
  );

  expect(screen.getAllByRole("switch")).toEqual([
    clipSwitch(),
    liveCcSwitch(),
    screen.getByRole("switch", { name: /^Dictation/ }),
  ]);
  expect(
    screen.getByText(/podcast playback audio to iFLYTEK for captions/),
  ).toBeVisible();
  expect(liveCcSwitch()).not.toBeChecked();
  expect(save).not.toHaveBeenCalled();

  await fireEvent.press(liveCcSwitch());

  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ id: "live_cc", version: "live-cc-v2" }),
    true,
  );
});

it("offers Dictation as an independent choice on Android and shows its disclosure before enabling", async () => {
  jest.replaceProperty(Platform, "OS", "android");
  await renderPreview();
  const dictation = () => screen.getByRole("switch", { name: /^Dictation/ });
  expect(screen.getAllByRole("switch")).toHaveLength(5);
  expect(dictation()).not.toBeChecked();
  const disclosure = screen.getByTestId("ai-consent-sharing-dictation");
  expect(disclosure).toHaveTextContent(/uses your microphone/);
  expect(disclosure).toHaveTextContent(/Alibaba Cloud may process your audio/);
  expect(dictation()).not.toBeChecked();

  await fireEvent.press(dictation());
  expect(dictation()).toBeChecked();
  expect(
    screen.getByRole("switch", { name: /^Explain a phrase/ }),
  ).not.toBeChecked();
});

it("keeps step-three actions and switch indicators steady while saving a choice", async () => {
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
  const finish = jest.fn();
  const nativeSwitch = jest.mocked(ExpoSettingsSwitch);
  const list = (pending: boolean) => (
    <AiConsentOptions
      navigation={{ finish, madeChoice: true }}
      options={options}
      onChange={onChange}
      pending={pending}
    />
  );
  const { rerender } = await render(list(false));
  const footerLabels = ["Continue", "Skip for now"];
  const footerStyles = () =>
    footerLabels.map((label) => StyleSheet.flatten(button(label).props.style));
  const restingStyles = footerStyles();

  nativeSwitch.mockClear();
  await rerender(list(true));
  expect(footerStyles()).toEqual(restingStyles);
  for (const label of footerLabels) {
    const action = button(label);
    expect(action).toBeDisabled();
    await fireEvent.press(action);
  }
  expect(finish).not.toHaveBeenCalled();
  expect(
    nativeSwitch.mock.calls.map(([props]) => props.disabled),
  ).not.toContain(true);
  const other = screen.getByRole("switch", { name: /^Explain a phrase/ });
  expect(other).toBeDisabled();
  expect(other).toBeChecked();
  await fireEvent.press(other);
  expect(onChange).not.toHaveBeenCalled();

  await rerender(list(false));
  await fireEvent.press(button("Continue"));
  expect(finish).toHaveBeenCalledTimes(1);
});
