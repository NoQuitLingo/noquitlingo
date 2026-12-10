import {
  act,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react-native";
import { AiConsentOptions } from "./AiConsentOptions";
import { AiConsentScreen } from "./AiConsentScreen";
import { ConsentDictationDemo } from "./ConsentDictationDemo";
import { ConsentLiveCaptionDemo } from "./ConsentLiveCaptionDemo";
import { ConsentPodcastClipDemo } from "./ConsentPodcastClipDemo";
import { ConsentLibraryDemo, ConsentPhraseDemo } from "./ConsentStepThreeDemos";

jest.mock(
  "react-native-safe-area-context",
  () => require("react-native-safe-area-context/jest/mock").default,
);
jest.mock("react-native-gesture-handler", () =>
  require("../../test/reactNativeGestureHandlerMock"),
);
jest.mock("lucide-react-native", () => {
  const Icon = () => null;
  // This flow asserts controls and sample content, not decorative glyphs.
  return new Proxy(
    { __esModule: true },
    {
      get: (module, name) =>
        name === "__esModule"
          ? module.__esModule
          : typeof name === "string" && name !== "then"
            ? Icon
            : undefined,
    },
  );
});

let mockReduceMotion = false;
jest.mock("react-native-reanimated", () => ({
  ...require("react-native-reanimated/mock"),
  useSharedValue: (initialValue: unknown) => {
    const ref = require("react").useRef(initialValue);
    return require("react").useRef({
      get value() {
        return ref.current;
      },
      set value(value: unknown) {
        ref.current = value;
      },
      get: () => ref.current,
      set: (value: unknown) => {
        ref.current = value;
      },
    }).current;
  },
  useReducedMotion: () => mockReduceMotion,
}));

jest.mock("../contextualLookup/useLookupDictation", () => ({
  useLookupDictation: () => {
    throw new Error("A consent sample must not mount the live microphone");
  },
}));

beforeEach(() => {
  mockReduceMotion = false;
  jest.useFakeTimers();
});
afterEach(() => jest.useRealTimers());

async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

it("automatically opens the phrase explanation and lets the learner replay it", async () => {
  await render(<ConsentPhraseDemo sampleExplanationLocale="en-US" />);
  const phone = within(screen.getByTestId("consent-phrase-phone"));
  await advance(1000);
  expect(phone.getByTestId("consent-phrase-sheet")).toBeVisible();
  expect(screen.queryByTestId("consent-phrase")).toBeNull();

  await fireEvent.press(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByTestId("consent-phrase-sheet")).toBeNull();
  await fireEvent.press(
    screen.getByRole("button", { name: "spill the beans" }),
  );
  expect(screen.getByTestId("consent-phrase-sheet")).toBeVisible();
});

it("automatically shows a collection proposal without applying it", async () => {
  await render(<ConsentLibraryDemo />);
  await advance(1000);
  const phone = within(screen.getByTestId("consent-library-phone"));
  expect(phone.getByText("Mystery")).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Apply collections" }),
  ).toBeVisible();

  await fireEvent.press(screen.getByRole("button", { name: "Close dialog" }));
  expect(screen.queryByText("Mystery")).toBeNull();
  await fireEvent.press(
    screen.getByRole("button", { name: "Organize with AI" }),
  );
  expect(
    screen.getByTestId("library-collection-organizer-prompt"),
  ).toBeVisible();
});

it("returns directly to the Settings list while the in-phone proposal is open", async () => {
  const onChange = jest.fn();
  const leaveSettings = jest.fn();
  await render(
    <AiConsentOptions
      navigation={{ back: leaveSettings }}
      onChange={onChange}
      options={[
        {
          id: "library",
          title: "Organize your library",
          summary: "Try sample collections",
          disclosure: "Sample disclosure",
          version: "v1",
          enabled: true,
        },
      ]}
    />,
  );

  expect(screen.queryByText("Try sample collections")).toBeNull();
  await fireEvent.press(
    screen.getByRole("button", {
      name: /^Organize your library.*Open example/,
    }),
  );
  await advance(1000);

  const phone = within(screen.getByTestId("consent-library-phone"));
  expect(phone.getByTestId("consent-library-organizer-sheet")).toBeVisible();
  expect(screen.queryByTestId("consent-library-organizer")).toBeNull();
  expect(phone.queryByRole("button", { name: "Back to features" })).toBeNull();
  await fireEvent.press(
    screen.getByRole("button", { name: "Back to features" }),
  );

  expect(screen.queryByTestId("consent-library-phone")).toBeNull();
  expect(screen.getByRole("header", { name: "AI permissions" })).toBeVisible();
  expect(
    screen.getByRole("switch", { name: "Organize your library" }),
  ).toBeChecked();
  expect(onChange).not.toHaveBeenCalled();
  expect(leaveSettings).not.toHaveBeenCalled();
});

function onboardingConsent() {
  return {
    data: null,
    failed: false,
    pending: false,
    madeChoice: false,
    reload: jest.fn(),
    save: jest.fn(),
  };
}

it("keeps onboarding disclosures, examples, and Skip usable without a permission snapshot", async () => {
  const finish = jest.fn();
  const consent = onboardingConsent();
  const { rerender } = await render(
    <AiConsentScreen finish={finish} consent={consent} />,
  );

  const openPhrase = () =>
    screen.getByRole("button", { name: "Explain a phrase. Open example" });
  const phraseSwitch = () =>
    screen.getByRole("switch", { name: "Explain a phrase" });
  const sharingToggle = () =>
    screen.getByRole("button", { name: "Explain a phrase. What’s shared" });
  expect(screen.getByTestId("ai-consent-sharing-phrase")).toBeVisible();
  expect(phraseSwitch()).toBeVisible();
  expect(phraseSwitch()).toBeDisabled();
  await fireEvent.press(sharingToggle());
  expect(screen.queryByTestId("ai-consent-sharing-phrase")).toBeNull();
  await fireEvent.press(openPhrase());
  await rerender(
    <AiConsentScreen finish={finish} consent={{ ...consent, failed: true }} />,
  );
  expect(screen.getByTestId("consent-phrase-phone")).toBeVisible();
  await fireEvent.press(
    screen.getByRole("button", { name: "Back to features" }),
  );

  expect(
    screen.getByRole("header", { name: "Choose which AI features to turn on" }),
  ).toBeVisible();
  expect(openPhrase()).toBeVisible();
  expect(screen.queryByText("Couldn’t load your AI permissions.")).toBeNull();
  expect(screen.getByTestId("ai-consent-sharing-phrase")).toHaveTextContent(
    /What’s shared: .*selected text/,
  );
  expect(phraseSwitch()).toBeDisabled();
  await fireEvent.press(phraseSwitch());
  expect(finish).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "Skip for now" }));
  expect(finish).toHaveBeenCalledTimes(1);
  expect(consent.save).not.toHaveBeenCalled();
});

it("replaces onboarding previews with the server's choices and sharing details after recovery", async () => {
  const finish = jest.fn();
  const consent = { ...onboardingConsent(), failed: true };
  const { rerender } = await render(
    <AiConsentScreen finish={finish} consent={consent} />,
  );
  await fireEvent.press(
    screen.getByRole("button", { name: "Explain a phrase. What’s shared" }),
  );
  await rerender(
    <AiConsentScreen
      finish={finish}
      consent={{
        ...consent,
        failed: false,
        data: {
          choices: [
            {
              feature: "phrase",
              enabled: true,
              disclosure_version: "phrase-v2",
              recipients: ["Example AI"],
            },
          ],
        },
      }}
    />,
  );

  const toggle = screen.getByRole("switch", { name: "Explain a phrase" });
  expect(toggle).toBeEnabled();
  expect(toggle).toBeChecked();
  expect(screen.getByTestId("ai-consent-sharing-phrase")).toHaveTextContent(
    /to Example AI/,
  );
  expect(
    screen.queryByRole("button", {
      name: "Organize your library. Open example",
    }),
  ).toBeNull();
  expect(consent.save).not.toHaveBeenCalled();
  await fireEvent.press(toggle);
  expect(consent.save).toHaveBeenCalledWith(
    expect.objectContaining({ id: "phrase", version: "phrase-v2" }),
    false,
  );
});

it.each([
  [
    "Alibaba Cloud",
    "Podcast Live CC and subtitle alignment send podcast audio to Alibaba Cloud. We don’t use your microphone.",
  ],
  [
    "LumoraLingo",
    "Live CC sends podcast audio to LumoraLingo. Tapping Align subtitles sends recent excerpts to Alibaba Cloud. We don’t use your microphone.",
  ],
])(
  "discloses Podcast subtitles sharing with %s for Live CC",
  async (captionRecipient, disclosure) => {
    const save = jest.fn(async () => undefined);
    await render(
      <AiConsentScreen
        back={jest.fn()}
        consent={{
          data: {
            choices: [
              {
                feature: "live_cc",
                enabled: false,
                recipients: [captionRecipient],
                disclosure_version: "combined-disclosure",
                alignment_recipients: ["Alibaba Cloud"],
              },
            ],
          },
          failed: false,
          pending: false,
          madeChoice: false,
          reload: jest.fn(),
          save,
        }}
      />,
    );
    expect(screen.getAllByRole("switch")).toHaveLength(1);
    const toggle = screen.getByRole("switch", { name: /^Podcast subtitles/ });
    expect(toggle).not.toBeChecked();
    expect(screen.getByText(`What’s shared: ${disclosure}`)).toBeVisible();
    await fireEvent.press(toggle);
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "live_cc",
        version: "combined-disclosure",
      }),
      true,
    );
  },
);

it("opens a contextual lookup, then dictates a draft in stages without sending", async () => {
  await render(<ConsentDictationDemo />);
  const phone = within(screen.getByTestId("consent-dictation-phone"));
  expect(phone.getByText("The surprise")).toBeVisible();
  expect(phone.queryByTestId("consent-dictation-lookup")).toBeNull();

  await advance(5000);
  const sheet = phone.getByTestId("consent-dictation-lookup");
  expect(sheet).toBeVisible();
  expect(
    screen.getByTestId("dictionary-explanation-section"),
  ).toHaveTextContent(/planning a surprise party for Maya/);
  // The scripted turn waits for real layout; fake timers alone cannot start it.
  expect(screen.getByDisplayValue("")).toBeVisible();
  expect(screen.queryByLabelText("Stop voice input")).toBeNull();
  await fireEvent(sheet, "layout", {
    nativeEvent: { layout: { x: 20, y: 180, width: 360, height: 350 } },
  });

  // The Reanimated mock finishes the push-in immediately.
  await advance(400);
  expect(screen.getByLabelText("Start voice input")).toBeVisible();
  await advance(200);
  expect(screen.getByLabelText("Stop voice input")).toBeVisible();
  await advance(1180);
  expect(screen.getByDisplayValue("Can you give me")).toBeVisible();
  expect(screen.getByLabelText("Send follow-up question")).toBeDisabled();
  await advance(1520);
  expect(
    screen.getByDisplayValue("Can you give me another example I can use"),
  ).toBeVisible();
  await advance(1190);
  expect(screen.getByLabelText("Stop voice input")).toBeVisible();
  expect(screen.getByLabelText("Send follow-up question")).toBeDisabled();

  await advance(150);
  expect(screen.queryByLabelText("Stop voice input")).toBeNull();
  expect(
    screen.getByDisplayValue(
      "Can you give me another example I can use with friends?",
    ),
  ).toBeVisible();
  expect(screen.getByLabelText("Send follow-up question")).toBeEnabled();
});

it("shows the finished Dictation example immediately with reduced motion", async () => {
  mockReduceMotion = true;
  await render(<ConsentDictationDemo />);
  expect(
    screen.getByDisplayValue(
      "Can you give me another example I can use with friends?",
    ),
  ).toBeVisible();
  expect(screen.queryByLabelText("Stop voice input")).toBeNull();
});

it("starts on the podcast cover and automatically opens Live CC without granting permission", async () => {
  const onChange = jest.fn();
  await render(
    <AiConsentOptions
      navigation={{ finish: jest.fn(), madeChoice: false }}
      onChange={onChange}
      options={[
        {
          id: "live_cc",
          title: "Live CC",
          summary: "Read captions while a podcast plays.",
          disclosure: "Sample sharing disclosure",
          version: "v1",
          enabled: false,
        },
      ]}
    />,
  );

  await fireEvent.press(
    screen.getByRole("button", { name: "Live CC. Open example" }),
  );
  const phone = within(screen.getByTestId("consent-live-cc-phone"));
  expect(phone.getByRole("button", { name: "Live CC" })).toBeVisible();
  await advance(1000);
  expect(phone.getByTestId("normal-player-artwork")).toBeVisible();

  await advance(1000);
  expect(phone.queryByTestId("normal-player-artwork")).toBeNull();
  expect(phone.getByRole("button", { name: "Turn off Live CC" })).toBeVisible();
  await advance(1000);
  expect(phone.getByText("The rain got heavier.")).toBeVisible();

  await fireEvent.press(
    screen.getByRole("button", { name: "Back to features" }),
  );
  expect(screen.queryByTestId("consent-live-cc-phone")).toBeNull();
  expect(screen.getByRole("switch", { name: /^Live CC/ })).not.toBeChecked();
  expect(onChange).not.toHaveBeenCalled();
});

it("shows the completed sample with reduced motion and doesn't restart it after a manual stop", async () => {
  mockReduceMotion = true;
  await render(<ConsentLiveCaptionDemo />);

  await fireEvent.press(screen.getByRole("button", { name: "Live CC" }));
  expect(
    screen.getByText("By the time we got to the door, our shoes were soaked."),
  ).toBeVisible();
  await fireEvent.press(
    screen.getByRole("button", { name: "Turn off Live CC" }),
  );

  await advance(2500);
  expect(screen.getByTestId("normal-player-artwork")).toBeVisible();
});

it("shows both Clip and Shake to Clip without dismissing the first transcript", async () => {
  await render(<ConsentPodcastClipDemo />);
  const phone = within(screen.getByTestId("consent-podcast-clip-phone"));
  await advance(1000);
  expect(phone.getByTestId("consent-podcast-clip-sheet")).toBeVisible();
  await advance(1000);
  expect(phone.getByText(/The rain got heavier/)).toBeVisible();

  await advance(4000);
  await advance(1000);
  expect(phone.getByText(/The rain got heavier/)).toBeVisible();
  await fireEvent.press(phone.getByRole("button", { name: "Close" }));

  expect(phone.queryByTestId("consent-podcast-clip-sheet")).toBeNull();
  expect(
    phone.getByText("Shake to Clip opens the same transcript."),
  ).toBeVisible();
});
