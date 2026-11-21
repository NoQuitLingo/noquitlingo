import { act, fireEvent, render, screen } from "@testing-library/react-native";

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

beforeEach(() => jest.useFakeTimers());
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

it("automatically starts the simulated Clip and reveals a local transcript", async () => {
  await render(<ConsentPodcastClipDemo>{null}</ConsentPodcastClipDemo>);
  await advance(1000);
  expect(screen.getByTestId("consent-podcast-clip-sheet")).toBeVisible();
  await advance(1000);
  expect(screen.getByText(/The rain got heavier/)).toBeVisible();
});
