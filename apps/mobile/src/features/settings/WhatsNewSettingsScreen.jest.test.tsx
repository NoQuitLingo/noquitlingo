import { fireEvent, screen } from "@testing-library/react-native";
import { renderWithProviders } from "../../test/renderWithProviders";
import WhatsNewSettingsScreen from "../../../app/settings/whats-new";

const mockReplace = jest.fn();

jest.mock("expo-router", () => ({
  useRouter: () => ({
    canGoBack: () => false,
    replace: mockReplace,
  }),
}));

jest.mock("@noquitlingo/shared/release-notes", () => ({
  readReleaseNotes: () => [
    {
      id: "resume-listening",
      version: "2.3.1",
      highlights: ["Resume a downloaded episode where you left off."],
    },
  ],
}));

it("shows a release and returns to About when opened without history", async () => {
  renderWithProviders(<WhatsNewSettingsScreen />);

  expect(await screen.findByText("What's New")).toBeTruthy();
  expect(screen.getByText("Version 2.3.1")).toBeTruthy();
  expect(
    screen.getByText("Resume a downloaded episode where you left off."),
  ).toBeTruthy();

  fireEvent.press(screen.getByLabelText("Back"));
  expect(mockReplace).toHaveBeenCalledWith("/settings/about");
});
