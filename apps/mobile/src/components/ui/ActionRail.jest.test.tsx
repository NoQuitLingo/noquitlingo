import { AccessibilityInfo, Text } from "react-native";
import { render, screen, waitFor } from "@testing-library/react-native";
import { ActionRail } from "./ActionRail";

it("keeps actions in a horizontal scroller without bouncing when Reduce Motion is on", async () => {
  const preference = jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockResolvedValue(true);
  try {
    render(
      <ActionRail testID="rail">
        <Text>Chapters</Text>
      </ActionRail>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("rail")).toHaveProp("bounces", false),
    );
    expect(screen.getByTestId("rail")).toHaveProp("horizontal", true);
    expect(screen.getByText("Chapters")).toBeOnTheScreen();
  } finally {
    preference.mockRestore();
  }
});
