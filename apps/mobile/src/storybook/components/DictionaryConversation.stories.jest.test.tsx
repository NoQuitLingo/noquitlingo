import { act, render, screen } from "@testing-library/react-native";
import { AccessibilityInfo } from "react-native";

import { showNativeAlert } from "../../components/ui/nativeDialog";
import { setupUser } from "../../test/renderWithProviders";
import {
  PartialStreamingLight,
  RetainedPartialFailureLight,
} from "./DictionaryConversation.stories";

jest.mock("lucide-react-native", () => ({
  Check: () => null,
  RefreshCw: () => null,
  RotateCcw: () => null,
}));

jest.mock("../../components/ui/nativeDialog", () => ({
  showNativeAlert: jest.fn(async () => true),
}));

jest.mock("../../features/contextualLookup/useLookupDictation", () => ({
  useLookupDictation: () => {
    throw new Error(
      "The conversation section fixture must not mount live dictation",
    );
  },
}));

describe("Dictionary Conversation story lifecycle", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    jest
      .spyOn(AccessibilityInfo, "announceForAccessibility")
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    expect(showNativeAlert).not.toHaveBeenCalled();
    expect(AccessibilityInfo.announceForAccessibility).not.toHaveBeenCalled();
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it("retries the retained partial answer locally without adding a turn and can restore the failure", async () => {
    const user = setupUser();
    render(RetainedPartialFailureLight.render());
    expect(
      screen.getByText(/A guess may have little evidence behind it/),
    ).toBeTruthy();
    expect(screen.getByText("Answer interrupted.")).toBeTruthy();
    expect(screen.queryByText(/^retry$/i)).toBeNull();

    await user.press(
      screen.getByRole("button", { name: "Retry follow-up answer" }),
    );
    expect(
      screen.getByText(/The hesitation supports the conclusion/),
    ).toBeTruthy();
    expect(
      screen.getAllByText("How is infer different from guess?"),
    ).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Retry follow-up answer" }),
    ).toBeNull();

    await user.press(screen.getByRole("button", { name: "Reset fixture" }));
    expect(
      screen.getByRole("button", { name: "Retry follow-up answer" }),
    ).toBeTruthy();
    expect(
      screen.queryByText(/The hesitation supports the conclusion/),
    ).toBeNull();
  });

  it("keeps the partial stream pending until completion and resets without native transition effects", async () => {
    const user = setupUser();
    render(PartialStreamingLight.render());
    expect(screen.getByLabelText("Generating follow-up answer")).toBeTruthy();
    act(() => jest.advanceTimersByTime(60_000));
    expect(screen.getByLabelText("Generating follow-up answer")).toBeTruthy();
    expect(
      screen.queryByText(/The hesitation supports the conclusion/),
    ).toBeNull();

    await user.press(
      screen.getByRole("button", { name: "Complete answer locally" }),
    );
    expect(screen.queryByLabelText("Generating follow-up answer")).toBeNull();
    expect(
      screen.getByText(/The hesitation supports the conclusion/),
    ).toBeTruthy();

    await user.press(screen.getByRole("button", { name: "Reset fixture" }));
    expect(screen.getByLabelText("Generating follow-up answer")).toBeTruthy();
  });
});
