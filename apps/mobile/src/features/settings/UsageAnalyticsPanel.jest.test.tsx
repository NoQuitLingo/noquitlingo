import React from "react";
import { Linking } from "react-native";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { UsageAnalytics } from "@lumoralingo/shared/telemetry";
import { UsageAnalyticsPanel } from "./UsageAnalyticsPanel";

jest.mock("../../telemetry/usageAnalytics", () => ({
  getMobileUsageAnalytics: () => null,
}));
// The native switch's platform rendering is owned by ExpoSettingsControls.
jest.mock("./ExpoSettingsControls", () => ({
  ExpoSettingsSwitch: ({
    label,
    ...props
  }: {
    label: string;
    disabled?: boolean;
    value: boolean;
  }) => {
    const { Switch } = require("react-native");
    return (
      <Switch
        {...props}
        accessibilityLabel={label}
        accessibilityState={{ disabled: props.disabled, checked: props.value }}
      />
    );
  },
}));
afterEach(() => jest.restoreAllMocks());

async function setup() {
  const values = new Map<string, string>([["functional-progress", "kept"]]);
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
  let next = 1;
  const owner = new UsageAnalytics({
    storage,
    randomUUID: () =>
      `00000000-0000-4000-8000-${(next++).toString(16).padStart(12, "0")}`,
    loadAdapter: async () => ({
      createPostHogAdapter: () => ({
        capture: () => true,
        flush: async () => {},
        discard: () => true,
        status: () => ({ active: true, dropped: 0, transportFailures: 0 }),
      }),
    }),
  });
  await owner.admit(
    {
      mode: "cloud",
      backend: "https://service.test/api",
      account: "123",
      admitted: true,
      platform: "ios",
      isCurrent: () => true,
    },
    {
      mode: "cloud",
      backend: "https://service.test/api",
      host: "https://capture.test",
      token: `phc_${"t".repeat(32)}`,
      environment: "staging",
      release: "settings-test",
      recipient: "Test recipient",
      privacyNotice: "https://service.test/privacy",
      syntheticAccountIds: [],
    },
  );
  render(<UsageAnalyticsPanel runtime={owner} />);
  return { owner, values, storage };
}

it("discloses the destination and changes only local optional consent on explicit actions", async () => {
  const h = await setup();
  const toggle = screen.getByRole("switch", { name: "Share usage data" });
  expect(toggle).not.toBeChecked();
  expect(
    screen.getByText(/Turning this off deletes unsent analytics/),
  ).toBeTruthy();
  expect(
    screen.getByText("Recipient: Test recipient (https://capture.test)"),
  ).toBeTruthy();
  await act(async () => {
    fireEvent(toggle, "valueChange", true);
  });
  expect(toggle).toBeChecked();
  expect(h.owner.consent.snapshot().collecting).toBe(true);
  await act(async () => {
    fireEvent(toggle, "valueChange", false);
  });
  expect(toggle).not.toBeChecked();
  expect(h.owner.consent.snapshot().decision).toBe("denied");
  expect(h.values.get("functional-progress")).toBe("kept");
  act(() => h.owner.leave());
  expect(toggle).toBeDisabled();
});

it("keeps unavailable or unsaved consent off and shows a stable recovery message", async () => {
  const view = render(<UsageAnalyticsPanel runtime={null} />);
  expect(
    screen.getByRole("switch", { name: "Share usage data" }),
  ).toBeDisabled();
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.getByText(/isn’t enabled on this server/)).toBeTruthy();
  expect(
    screen.queryByText(/Turning this off deletes unsent analytics/),
  ).toBeNull();
  view.unmount();
  const h = await setup();
  jest.spyOn(h.storage, "setItem").mockImplementation(() => {
    throw new Error("secret native storage path");
  });
  await act(async () => {
    fireEvent(screen.getByRole("switch"), "valueChange", true);
  });
  expect(screen.getByRole("switch")).not.toBeChecked();
  expect(screen.getByRole("alert")).toHaveTextContent(
    /could not save your choice/,
  );
  expect(screen.queryByText(/secret native/)).toBeNull();
  act(() => h.owner.leave());
});

it("opens only the disclosed privacy notice and retains a usable retry after failure", async () => {
  const h = await setup();
  const open = jest
    .spyOn(Linking, "openURL")
    .mockRejectedValueOnce(new Error("private native failure"))
    .mockResolvedValue(undefined);
  const link = screen.getByRole("link", { name: "Privacy notice" });
  fireEvent.press(link);
  await screen.findByText(/couldn't open the privacy notice/);
  expect(open).toHaveBeenCalledWith("https://service.test/privacy");
  fireEvent.press(link);
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(h.owner.consent.snapshot().decision).toBe("unset");
  act(() => h.owner.leave());
});
