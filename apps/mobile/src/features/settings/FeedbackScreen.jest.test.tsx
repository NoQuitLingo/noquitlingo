import React from "react";
import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import { renderWithProviders } from "../../test/renderWithProviders";
const mockSubmit = jest.fn();
const mockPick = jest.fn();
jest.mock("expo-image-picker", () => ({
  launchImageLibraryAsync: (...args: unknown[]) => mockPick(...args),
}));
let mockEpoch = 1;
jest.mock("@lumoralingo/api", () => ({
  FEEDBACK_LIMITS: {
    message: 5000,
    screenshots: 3,
    imageBytes: 5 * 1024 * 1024,
  },
  authService: { captureRuntimeGuard: () => () => true },
  feedbackApi: { submit: (...args: unknown[]) => mockSubmit(...args) },
}));
jest.mock("@lumoralingo/store", () => ({
  useAuthStore: () => ({ sessionScope: "a" }),
}));
jest.mock("@lumoralingo/shared", () => ({
  useCacheAdmission: () => ({ epoch: mockEpoch }),
  useFeedbackCapability: () => ({ data: { enabled: true } }),
}));
jest.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => null,
}));
jest.mock("../../lib/nativeMultipartFetch", () => ({
  nativeMultipartFetch: jest.fn(),
}));
jest.mock("expo-router", () => ({
  useRouter: () => ({
    back: jest.fn(),
    canGoBack: () => true,
    replace: jest.fn(),
  }),
}));
jest.mock("expo-crypto", () => ({
  randomUUID: () => "11111111-1111-4111-8111-111111111111",
}));
jest.mock("./ExpoSettingsControls", () => ({
  SettingsActionButton: ({
    label,
    onPress,
    disabled,
  }: {
    label: string;
    onPress: () => void;
    disabled: boolean;
  }) => {
    const { Pressable, Text } = require("react-native");
    return (
      <Pressable
        accessibilityRole="button"
        disabled={disabled}
        onPress={onPress}
      >
        <Text>{label}</Text>
      </Pressable>
    );
  },
}));
import FeedbackScreen from "./FeedbackScreen";

it("preserves text after failure, reuses its identity on retry and reports success only after receipt", async () => {
  mockSubmit
    .mockRejectedValueOnce(new Error("failed"))
    .mockResolvedValueOnce({ received: true });
  renderWithProviders(<FeedbackScreen />);
  fireEvent.changeText(
    await screen.findByLabelText("Your feedback"),
    "The controls overlap",
  );
  fireEvent.press(screen.getByRole("button", { name: "Send feedback" }));
  await screen.findByRole("alert");
  expect(screen.getByLabelText("Your feedback").props.value).toBe(
    "The controls overlap",
  );
  fireEvent.press(screen.getByRole("button", { name: "Send feedback" }));
  await waitFor(() =>
    expect(
      screen.getByText("Thanks! Your feedback was received."),
    ).toBeTruthy(),
  );
  expect(mockSubmit.mock.calls[0][1]).toBe(mockSubmit.mock.calls[1][1]);
});
it("accepts an allowlisted screenshot extension when the system picker omits MIME metadata", async () => {
  mockPick.mockResolvedValueOnce({
    canceled: false,
    assets: [
      {
        uri: "file:///selected-screen.PNG",
        fileName: "selected-screen.PNG",
        fileSize: 1024,
        width: 480,
        height: 320,
      },
    ],
  });
  renderWithProviders(<FeedbackScreen />);
  fireEvent.press(
    await screen.findByRole("button", { name: "Add screenshots" }),
  );
  expect(
    await screen.findByRole("button", { name: "Remove screenshot 1" }),
  ).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});
it("clears drafts on account-admission changes", async () => {
  const view = renderWithProviders(<FeedbackScreen />);
  fireEvent.changeText(
    await screen.findByLabelText("Your feedback"),
    "Private draft",
  );
  mockEpoch++;
  view.rerender(<FeedbackScreen />);
  expect(screen.getByLabelText("Your feedback").props.value).toBe("");
});
