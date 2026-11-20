import { fireEvent, screen } from "@testing-library/react-native";
import { renderWithProviders } from "../../test/renderWithProviders";
import OpenSourceLicensesScreen from "../../../app/settings/open-source-licenses";

const mockReplace = jest.fn();

jest.mock("expo-router", () => ({
  useRouter: () => ({
    canGoBack: () => false,
    replace: mockReplace,
  }),
}));

it("discloses the bundled notice and returns to About without route history", async () => {
  renderWithProviders(<OpenSourceLicensesScreen />);

  expect(await screen.findByText("Open-source licenses")).toBeTruthy();
  const copyright = /Copyright \(c\).*Lucide Icons and Contributors/;
  expect(screen.queryByText(copyright)).toBeNull();

  fireEvent.press(screen.getByText("Lucide"));
  expect(screen.getByText(copyright)).toBeTruthy();
  fireEvent.press(screen.getByText("Lucide"));
  expect(screen.queryByText(copyright)).toBeNull();

  fireEvent.press(screen.getByLabelText("Back"));
  expect(mockReplace).toHaveBeenCalledWith("/settings/about");
});
