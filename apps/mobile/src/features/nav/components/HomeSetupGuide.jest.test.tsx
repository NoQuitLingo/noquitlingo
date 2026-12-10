import { useState } from "react";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { I18nManager } from "react-native";
import { renderWithProviders } from "../../../test/renderWithProviders";
import { HomeSetupGuide } from "./HomeSetupGuide";
import type { SetupPage } from "./HomeSetupPager";

const mockChooseFiles = jest.fn(async () => undefined);
jest.mock("../../content-upload/MobileContentUploadProvider", () => ({
  useMobileContentUploads: () => ({
    chooseFiles: mockChooseFiles,
    snapshot: { items: [], totalCount: 0, isActive: false, failedCount: 0 },
  }),
}));
jest.mock("../../content-upload/MobileContentUploadProgressBubble", () => ({
  MobileContentUploadProgressCard: () => null,
}));
jest.mock("./HomeSetupPodcasts", () => {
  const { Button } = require("react-native");
  return {
    HomeSetupPodcasts: ({
      canFinish,
      onFinish,
    }: {
      canFinish: boolean;
      onFinish: () => void;
    }) => <Button title={canFinish ? "Done" : "Not now"} onPress={onFinish} />,
  };
});
jest.mock("../../ai-consent/ConsentStepThreeDemos", () => ({
  ConsentLibraryDemo: () => null,
  ConsentPhraseDemo: () => null,
}));
jest.mock("lucide-react-native", () => ({
  ArrowLeft: () => null,
  ArrowRight: () => null,
  BookOpen: () => null,
  ChevronDown: () => null,
  ChevronLeft: () => null,
  ChevronRight: () => null,
  ChevronUp: () => null,
  FileUp: () => null,
}));
jest.mock("react-native-gesture-handler", () =>
  require("../../../test/reactNativeGestureHandlerMock"),
);
jest.mock("react-native-reanimated", () => ({
  ...require("react-native-reanimated/mock"),
  useAnimatedRef: () => require("react").useCallback(() => 1, []),
  measure: () => ({ pageX: 0, pageY: 100, width: 390, height: 100 }),
}));

const direction = Object.getOwnPropertyDescriptor(I18nManager, "isRTL")!;
afterEach(() => {
  Object.defineProperty(I18nManager, "isRTL", direction);
  jest.clearAllMocks();
});

function setup(
  initial: SetupPage = "book",
  totalSteps: 2 | 3 = 3,
  bookAdded = false,
) {
  const finish = jest.fn();
  const bookReady = jest.fn();
  const consent = {
    data: {
      choices: [
        {
          feature: "phrase" as const,
          enabled: false,
          disclosure_version: "v1",
          recipients: ["Example"],
        },
      ],
    },
    failed: false,
    pending: false,
    madeChoice: false,
    reload: jest.fn(),
    save: jest.fn(async () => undefined),
  };
  function Guide() {
    const [step, setStep] = useState(initial);
    return (
      <HomeSetupGuide
        step={step}
        totalSteps={totalSteps}
        consent={consent}
        active
        bookAdded={bookAdded}
        hasBook={bookAdded}
        hasPodcast={false}
        onStep={setStep}
        onBookReady={() => {
          bookReady();
          setStep("podcasts");
        }}
        onFinish={finish}
      />
    );
  }
  renderWithProviders(<Guide />);
  return { bookReady, finish, saveConsent: consent.save };
}

function beginSwipe(translationX: number, absoluteY = 400) {
  const { __handlers } = screen.getByTestId("mobile-home-setup").props.gesture;
  const fail = jest.fn();
  const event = { translationX, velocityX: 0 };
  act(() => {
    __handlers.onTouchesDown(
      { allTouches: [{ absoluteX: 195, absoluteY }] },
      { fail },
    );
    if (fail.mock.calls.length) return;
    __handlers.onStart?.(event);
    __handlers.onUpdate?.(event);
  });
  return (success = true) =>
    act(async () => {
      if (fail.mock.calls.length) return;
      __handlers.onEnd(event, success);
      __handlers.onFinalize?.(event, success);
    });
}

const swipe = (translationX: number, absoluteY?: number) =>
  beginSwipe(translationX, absoluteY)();

const heading = (name: string) => screen.getByRole("header", { name });
const button = (name: string) => screen.getByRole("button", { name });

it("switches content and updates the shared progress bar on swipe release, without finishing or changing consent", async () => {
  const { finish, saveConsent } = setup();
  await act(async () => {
    fireEvent.press(button("Choose a file"));
  });
  expect(mockChooseFiles).toHaveBeenCalledWith("reading");
  const release = beginSwipe(-160);
  expect(heading("Add a book")).toBeVisible();
  expect(screen.getByRole("progressbar")).toHaveAccessibilityValue({ now: 1 });
  await release();
  expect(heading("Find podcasts")).toBeVisible();
  expect(screen.getByRole("progressbar")).toHaveAccessibilityValue({ now: 2 });
  expect(screen.queryByRole("header", { name: "Add a book" })).toBeNull();

  await swipe(-160, 150); // The category/search controls keep their own gestures.
  expect(heading("Find podcasts")).toBeVisible();
  await swipe(-160);
  expect(heading("Choose which AI features to turn on")).toBeVisible();
  expect(screen.getByRole("progressbar")).toHaveAccessibilityValue({ now: 3 });
  await swipe(-160); // Paging beyond the last step is not a confirmation.
  await beginSwipe(160)(false); // An interrupted swipe cannot select a step.
  expect(heading("Choose which AI features to turn on")).toBeVisible();
  expect(finish).not.toHaveBeenCalled();

  await fireEvent.press(button("Explain a phrase. Open example"));
  expect(screen.queryByRole("progressbar")).toBeNull();
  await swipe(160);
  expect(button("Back to features")).toBeVisible();
  await fireEvent.press(button("Back to features"));
  await swipe(160);
  expect(heading("Find podcasts")).toBeVisible();
  await fireEvent.press(button("Back"));
  expect(heading("Add a book")).toBeVisible();
  await fireEvent.press(button("Skip to podcasts"));
  await fireEvent.press(button("Not now"));
  await fireEvent.press(button("Skip for now"));
  expect(finish).toHaveBeenCalledTimes(1);
  expect(saveConsent).not.toHaveBeenCalled();
});

it("reverses swipe directions in RTL and lets a learner revisit an already completed book step", async () => {
  Object.defineProperty(I18nManager, "isRTL", {
    configurable: true,
    value: true,
  });
  const { bookReady, finish } = setup("podcasts", 2, true);
  await swipe(160);
  expect(heading("Find podcasts")).toBeVisible();
  await swipe(-160);
  expect(heading("Add a book")).toBeVisible();
  expect(bookReady).not.toHaveBeenCalled();
  await swipe(160);
  expect(heading("Find podcasts")).toBeVisible();
  expect(finish).not.toHaveBeenCalled();
  await fireEvent.press(button("Done"));
  expect(finish).toHaveBeenCalledTimes(1);
});
