import { render, screen, fireEvent } from "@testing-library/react-native";
import ConsentPreviewRoute from "../../../app/auth/consent-preview";
import { AiConsentOptions } from "../../features/ai-consent/AiConsentOptions";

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
    expect(screen.queryByText("More ways to learn")).toBeNull();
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

const button = (name: string | RegExp) => screen.getByRole("button", { name });

it("finishes without opting in and keeps disclosures separate from Settings switches", async () => {
  await renderPreview();
  expect(screen.queryByRole("switch")).toBeNull();
  await fireEvent.press(button("Finish"));
  await fireEvent.press(button("AI permissions"));
  const choices = screen.getAllByTestId(/^ai-consent-toggle-/);
  expect(choices).toHaveLength(5);
  for (const choice of choices) expect(choice).not.toBeChecked();
  const details = () => screen.queryByTestId("ai-consent-sharing-clip");
  expect(details()).toBeNull();
  await fireEvent.press(button("Podcast Clips. What’s shared"));
  expect(details()).toHaveTextContent(/We don’t use your microphone\./);
  await fireEvent.press(screen.getByTestId("ai-consent-toggle-clip"));
  expect(screen.getByTestId("ai-consent-toggle-clip")).toBeChecked();
  await fireEvent.press(button("Podcast Clips. What’s shared"));
  expect(details()).toBeNull();
  expect(screen.getByTestId("ai-consent-toggle-clip")).toBeChecked();
});

it("lets a learner review alignment without turning off Live CC", async () => {
  const onChange = jest.fn();
  await render(
    <AiConsentOptions
      navigation={{ back: jest.fn() }}
      onChange={onChange}
      options={[
        {
          id: "live_cc",
          title: "Podcast subtitles",
          enabled: true,
          version: "v2",
          summary: "Captions",
          disclosure: "Audio to Fixture",
          alignmentReview: true,
        },
      ]}
    />,
  );
  await fireEvent.press(button(/Podcast subtitles.*shared/));
  expect(screen.getByText("Audio to Fixture")).toBeVisible();
  await fireEvent.press(button(/Allow subtitle alignment/));
  expect(onChange).toHaveBeenCalledWith(
    expect.objectContaining({ id: "live_cc", version: "v2" }),
    true,
  );
});
