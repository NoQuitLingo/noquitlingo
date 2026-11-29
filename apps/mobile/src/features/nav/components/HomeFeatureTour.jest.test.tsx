import { act, fireEvent, screen } from "@testing-library/react-native";
import { I18nManager } from "react-native";
import { renderWithProviders } from "../../../test/renderWithProviders";
import { HomeFeatureTour } from "./HomeFeatureTour";

jest.mock("react-native-gesture-handler", () =>
  require("../../../test/reactNativeGestureHandlerMock"),
);

const direction = Object.getOwnPropertyDescriptor(I18nManager, "isRTL")!;
afterEach(() => Object.defineProperty(I18nManager, "isRTL", direction));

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

it.each([false, true])(
  "swaps paired cards and offers the setup action only on the fourth slide (RTL: %s)",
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
      screen.getByRole("header", { name: "Read a chapter. Or listen." }),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
    expect(button("Books")).toBeSelected();
    await fireEvent.press(button("Podcast library"));
    expect(button("Podcast library")).toBeSelected();
    await swipe(Math.sign(forward) * 14);
    expect(button("Podcast library")).toBeSelected();
    await swipe(forward);
    expect(
      screen.getByRole("header", { name: "What does that phrase mean here?" }),
    ).toBeVisible();
    expect(button("Reader")).toBeVisible();
    expect(button("Phrase lookup")).toBeVisible();
    await swipe(-forward);
    expect(button("Books")).toBeVisible();
    await swipe(forward);
    await swipe(forward);
    expect(
      screen.getByRole("header", { name: "Hear the line you missed." }),
    ).toBeVisible();
    expect(button("Listen")).toBeVisible();
    expect(button("Intensive listening")).toBeVisible();
    await swipe(forward);
    expect(
      screen.getByRole("header", { name: "Where did your study time go?" }),
    ).toBeVisible();
    expect(button("Study time")).toBeVisible();
    expect(button("Podcast ranking")).toBeVisible();
    expect(start).not.toHaveBeenCalled();
    await fireEvent.press(button("Continue"));
    expect(start).toHaveBeenCalledTimes(1);
  },
);
