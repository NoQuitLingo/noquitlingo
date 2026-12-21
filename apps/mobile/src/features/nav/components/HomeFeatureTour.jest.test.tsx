import { act, fireEvent, screen } from "@testing-library/react-native";
import { I18nManager } from "react-native";
import { renderWithProviders } from "../../../test/renderWithProviders";
import { HomeFeatureTour } from "./HomeFeatureTour";

jest.mock("react-native-gesture-handler", () =>
  require("../../../test/reactNativeGestureHandlerMock"),
);

const mockLocalDictionaryAvailable = jest.fn(() => false);
jest.mock("../../../../modules/local-dictionaries", () => ({
  isLocalDictionaryAvailable: () => mockLocalDictionaryAvailable(),
}));

const direction = Object.getOwnPropertyDescriptor(I18nManager, "isRTL")!;
afterEach(() => {
  Object.defineProperty(I18nManager, "isRTL", direction);
  mockLocalDictionaryAvailable.mockReturnValue(false);
});

async function swipe(translationX: number) {
  const { __handlers } = screen.getByTestId("mobile-home-tour-artwork").props
    .gesture;
  await act(() => {
    const event = { translationX, velocityX: 0 };
    __handlers.onStart();
    __handlers.onUpdate(event);
    __handlers.onEnd(event, true);
    __handlers.onFinalize(event, true);
  });
}

it("highlights local dictionaries on devices that support them", async () => {
  mockLocalDictionaryAvailable.mockReturnValue(true);
  renderWithProviders(<HomeFeatureTour />);
  await fireEvent.press(screen.getByRole("tab", { name: "Dictionary" }));
  expect(
    screen.getByRole("header", { name: "Use your own local dictionaries" }),
  ).toBeVisible();
});

it.each([false, true])(
  "swaps paired cards and offers setup only on the final Dictionary slide (RTL: %s)",
  async (rtl) => {
    Object.defineProperty(I18nManager, "isRTL", {
      configurable: true,
      value: rtl,
    });
    const start = jest.fn();
    renderWithProviders(<HomeFeatureTour onStartSetup={start} />);
    const forward = rtl ? 180 : -180;
    const button = (name: string) => screen.getByRole("button", { name });
    expect(
      screen.getByRole("header", {
        name: "Learn English with books and podcasts",
      }),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
    expect(button("Books")).toBeSelected();
    await fireEvent.press(button("Podcast library"));
    expect(button("Podcast library")).toBeSelected();
    await swipe(Math.sign(forward) * 14);
    expect(button("Podcast library")).toBeSelected();
    await swipe(forward);
    expect(
      screen.getByRole("header", { name: "Understand more with context" }),
    ).toBeVisible();
    expect(button("Reader")).toBeVisible();
    expect(button("Phrase lookup")).toBeVisible();
    await swipe(-forward);
    expect(button("Books")).toBeVisible();
    await swipe(forward);
    await swipe(forward);
    expect(
      screen.getByRole("header", {
        name: "Listen sentence by sentence with the transcript",
      }),
    ).toBeVisible();
    expect(button("Listen")).toBeVisible();
    expect(button("Intensive listening")).toBeVisible();
    await swipe(forward);
    expect(
      screen.getByRole("header", {
        name: "Track your reading and listening time",
      }),
    ).toBeVisible();
    expect(button("Study time")).toBeVisible();
    expect(button("Podcast ranking")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
    await swipe(forward);
    expect(screen.getByRole("header", { name: "Dictionary" })).toBeVisible();
    expect(button("In-app lookup")).toBeVisible();
    expect(button("Safari lookup on iPhone")).toBeVisible();
    expect(start).not.toHaveBeenCalled();
    await fireEvent.press(button("Continue"));
    expect(start).toHaveBeenCalledTimes(1);
  },
);
