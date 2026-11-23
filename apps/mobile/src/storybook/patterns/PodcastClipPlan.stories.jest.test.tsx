import { podcastReviewApi } from "@lumoralingo/api";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

import { setupUser } from "../../test/renderWithProviders";
import {
  LoadingLight,
  ReadyLight,
  UnavailableLight,
  ZeroClipsLight,
} from "./PodcastClipPlan.stories";

jest.mock("lucide-react-native", () => ({
  AudioLines: () => null,
  Check: () => null,
  Info: () => null,
  RefreshCw: () => null,
  RotateCcw: () => null,
  Scissors: () => null,
  X: () => null,
}));

describe("Podcast Clip Plan story lifecycle", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest
      .spyOn(podcastReviewApi, "createPlan")
      .mockRejectedValue(new Error("Unexpected API call"));
    jest
      .spyOn(podcastReviewApi, "confirmPlan")
      .mockRejectedValue(new Error("Unexpected API call"));
  });

  afterEach(() => {
    expect(podcastReviewApi.createPlan).not.toHaveBeenCalled();
    expect(podcastReviewApi.confirmPlan).not.toHaveBeenCalled();
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it("holds saving, retains the selected plan on failure, and supports local retry and reset", async () => {
    const user = setupUser();
    render(ReadyLight.render());
    fireEvent(screen.getByLabelText("Clip coverage"), "accessibilityAction", {
      nativeEvent: { actionName: "increment" },
    });
    await user.press(screen.getByRole("button", { name: "Save 3 Clips" }));

    act(() => jest.advanceTimersByTime(60_000));
    expect(screen.getByRole("button", { name: "Save 3 Clips" })).toBeDisabled();
    expect(screen.getByLabelText("Clip coverage")).toBeDisabled();

    await user.press(screen.getByRole("button", { name: "Fail save locally" }));
    expect(
      screen.getByText(/couldn't prepare these review Clips/),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save 3 Clips" })).toBeEnabled();
    await user.press(screen.getByRole("button", { name: "Save 3 Clips" }));
    await user.press(
      screen.getByRole("button", { name: "Complete save locally" }),
    );
    expect(
      screen.getByRole("button", { name: "3 Clips saved" }),
    ).toBeDisabled();

    await user.press(screen.getByRole("button", { name: "Reset fixture" }));
    expect(screen.getByRole("button", { name: "Save 2 Clips" })).toBeEnabled();
    expect(
      screen.queryByText(/couldn't prepare these review Clips/),
    ).toBeNull();
  });

  it("keeps loading and unavailable states until explicit local recovery", async () => {
    const user = setupUser();
    const loading = render(LoadingLight.render());
    act(() => jest.advanceTimersByTime(60_000));
    expect(screen.getByText("Finding useful moments…")).toBeTruthy();
    await user.press(screen.getByRole("button", { name: "Complete loading" }));
    expect(screen.getByRole("button", { name: "Save 2 Clips" })).toBeEnabled();
    loading.unmount();

    render(UnavailableLight.render());
    expect(screen.getByText("Clip Plan unavailable")).toBeTruthy();
    await user.press(screen.getByRole("button", { name: "Retry locally" }));
    expect(screen.getByRole("button", { name: "Save 2 Clips" })).toBeEnabled();
    await user.press(screen.getByRole("button", { name: "Reset fixture" }));
    expect(screen.getByText("Clip Plan unavailable")).toBeTruthy();
  });

  it("preserves the zero-clip save guard when coverage changes", async () => {
    const user = setupUser();
    render(ZeroClipsLight.render());
    fireEvent(screen.getByLabelText("Clip coverage"), "accessibilityAction", {
      nativeEvent: { actionName: "increment" },
    });
    const save = screen.getByRole("button", { name: "Save 0 Clips" });
    expect(save).toBeDisabled();
    await user.press(save);
    expect(
      screen.queryByRole("button", { name: "Complete save locally" }),
    ).toBeNull();
  });
});
