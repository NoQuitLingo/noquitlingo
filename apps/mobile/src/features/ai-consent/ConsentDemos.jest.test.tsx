import { act, fireEvent, render, screen } from "@testing-library/react-native";

import { ConsentDictationDemo } from "./ConsentDictationDemo";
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
  useSharedValue: (value: unknown) =>
    require("react").useRef({ value }).current,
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
  await advance(1000);
  expect(screen.getByTestId("consent-phrase-sheet")).toBeVisible();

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
  expect(screen.getByText("Mystery")).toBeVisible();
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

it("shows a scripted listening turn in the actual composer and leaves its question unsent", async () => {
  await render(<ConsentDictationDemo />);
  expect(screen.getByTestId("consent-dictation-lookup")).toBeVisible();
  expect(screen.getByDisplayValue("")).toBeVisible();
  await advance(2500);
  expect(screen.getByLabelText("Stop voice input")).toBeVisible();
  expect(screen.getByLabelText("Send follow-up question")).toBeDisabled();
  await advance(1200);
  expect(
    screen.getByDisplayValue("Can you give me another example?"),
  ).toBeVisible();
});

it("shows the finished Dictation example immediately with reduced motion", async () => {
  mockReduceMotion = true;
  await render(<ConsentDictationDemo />);
  expect(
    screen.getByDisplayValue("Can you give me another example?"),
  ).toBeVisible();
  expect(screen.queryByLabelText("Stop voice input")).toBeNull();
});

it("automatically starts the simulated Clip and reveals a local transcript", async () => {
  await render(<ConsentPodcastClipDemo>{null}</ConsentPodcastClipDemo>);
  await advance(1000);
  expect(screen.getByTestId("consent-podcast-clip-sheet")).toBeVisible();
  await advance(1000);
  expect(screen.getByText(/The rain got heavier/)).toBeVisible();
});
