import React from "react";
import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import {
  getActiveNativeNotice,
  resetNativeNoticesForTests,
} from "../../components/ui/nativeNotice";
import { renderWithProviders } from "../../test/renderWithProviders";
const mockSubmit = jest.fn();
const mockPick = jest.fn();
jest.mock("expo-image-picker", () => ({
  launchImageLibraryAsync: (...args: unknown[]) => mockPick(...args),
}));
let mockEpoch = 1;
jest.mock("@lumoralingo/api", () => ({
  ...jest.requireActual("@lumoralingo/api"),
  authService: { captureRuntimeGuard: () => () => true },
  feedbackApi: { submit: (...args: unknown[]) => mockSubmit(...args) },
}));
jest.mock("@lumoralingo/store", () => ({
  useAuthStore: () => ({
    sessionScope: "a",
    user: {
      email: "reader@example.com",
      is_verified: false,
      email_verification_required: true,
    },
  }),
}));
jest.mock("@lumoralingo/shared", () => ({
  useCacheAdmission: () => ({ epoch: mockEpoch }),
  useFeedbackCapability: () => ({
    data: { enabled: true },
    canSubmit: () => true,
  }),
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
jest.mock("./EmailVerificationCard", () => ({
  EmailVerificationCard: () => null,
}));
import FeedbackScreen from "./FeedbackScreen";
import VerifyEmailScreen from "../../../app/auth/verify-email";

beforeEach(() => {
  mockSubmit.mockReset();
  mockPick.mockReset();
  resetNativeNoticesForTests();
});

it("keeps feedback off email verification even when it is available", () => {
  renderWithProviders(<VerifyEmailScreen />);
  expect(screen.queryByRole("button", { name: "Send feedback" })).toBeNull();
  expect(screen.queryByLabelText("Your feedback")).toBeNull();
  expect(screen.getByRole("button", { name: "Log out" })).toBeTruthy();
});

it("keeps the composer accessible and shows only the feedback limits as guidance", () => {
  renderWithProviders(<FeedbackScreen />);

  expect(screen.getByLabelText("Your feedback")).toBe(
    screen.getByPlaceholderText("Your feedback"),
  );
  expect(screen.queryByText("Your feedback")).toBeNull();
  expect(screen.queryByText(/Your account reference/)).toBeNull();
  expect(
    screen.getByText("Max: 5,000 chars · 3 screenshots · 5 MB each"),
  ).toBeTruthy();
});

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
  await waitFor(() =>
    expect(getActiveNativeNotice()).toMatchObject({
      message: { id: "settings:feedback.mobile.sendFailed" },
      tone: "warning",
    }),
  );
  expect(screen.queryByRole("alert")).toBeNull();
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
it("reports a picker failure without attributing it to photo permissions", async () => {
  mockPick.mockRejectedValueOnce(new Error("Could not read the selected file"));
  renderWithProviders(<FeedbackScreen />);
  fireEvent.press(
    await screen.findByRole("button", { name: "Add screenshots" }),
  );
  await waitFor(() =>
    expect(getActiveNativeNotice()).toMatchObject({
      message: { id: "settings:feedback.attachFailedNotice" },
      tone: "warning",
    }),
  );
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
  const remove = await screen.findByRole("button", {
    name: "Remove screenshot 1",
  });
  expect(screen.queryByText("Remove screenshot 1")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.press(remove);
  expect(
    screen.queryByRole("button", { name: "Remove screenshot 1" }),
  ).toBeNull();
});
it("uploads HEIC and PNG-labeled selections by URI without client conversion", async () => {
  mockPick.mockResolvedValueOnce({
    canceled: false,
    assets: [
      {
        uri: "file:///capture.HEIC",
        fileName: "capture.HEIC",
        mimeType: "application/octet-stream",
        fileSize: 1024,
      },
      {
        uri: "file:///misnamed.png",
        fileName: "misnamed.png",
        mimeType: "image/png",
        fileSize: 1024,
      },
    ],
  });
  mockSubmit.mockResolvedValueOnce({ received: true });
  const append = jest.spyOn(FormData.prototype, "append");
  try {
    renderWithProviders(<FeedbackScreen />);
    fireEvent.press(
      await screen.findByRole("button", { name: "Add screenshots" }),
    );
    await screen.findByRole("button", { name: "Remove screenshot 2" });
    fireEvent.changeText(screen.getByLabelText("Your feedback"), "A report");
    fireEvent.press(screen.getByRole("button", { name: "Send feedback" }));
    await screen.findByText("Thanks! Your feedback was received.");
    expect(append.mock.calls.filter(([key]) => key === "screenshots")).toEqual([
      [
        "screenshots",
        {
          uri: "file:///capture.HEIC",
          name: "screenshot-0",
          type: "image/heic",
        },
      ],
      [
        "screenshots",
        {
          uri: "file:///misnamed.png",
          name: "screenshot-1",
          type: "image/png",
        },
      ],
    ]);
  } finally {
    append.mockRestore();
  }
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
