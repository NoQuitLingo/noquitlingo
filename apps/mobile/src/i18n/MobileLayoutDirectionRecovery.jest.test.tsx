import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  userEvent,
} from "@testing-library/react-native";
import { createI18nRuntime } from "@noquitlingo/i18n";
import { I18nProvider } from "@noquitlingo/i18n/react";

import { reportMobileActionFailure } from "../utils/mobileActionFailure";
import { MobileLayoutDirectionRecovery } from "./MobileLayoutDirectionRecovery";

jest.mock("../utils/mobileActionFailure", () => ({
  reportMobileActionFailure: jest.fn(),
}));

describe("MobileLayoutDirectionRecovery", () => {
  it("shows localized Arabic recovery, hands off the splash, and restarts only on an explicit press", async () => {
    const runtime = await createI18nRuntime({ locale: "ar-SA" });
    const onLayout = jest.fn();
    let finishRestart!: () => void;
    const reloadApp = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          finishRestart = resolve;
        }),
    );
    render(
      <I18nProvider runtime={runtime}>
        <MobileLayoutDirectionRecovery
          onLayout={onLayout}
          reloadApp={reloadApp}
        />
      </I18nProvider>,
    );
    expect(
      screen.getByRole("header", { name: runtime.t("common:recovery.title") }),
    ).toBeTruthy();
    expect(screen.getByText(runtime.t("common:recovery.message"))).toBeTruthy();
    expect(reloadApp).not.toHaveBeenCalled();
    fireEvent(screen.getByTestId("mobile-layout-direction-recovery"), "layout");
    expect(onLayout).toHaveBeenCalledTimes(1);
    const user = userEvent.setup();
    const button = screen.getByRole("button", {
      name: runtime.t("common:recovery.action"),
    });
    await user.press(button);
    expect(reloadApp).toHaveBeenCalledTimes(1);
    expect(button.props.accessibilityState).toMatchObject({
      busy: true,
      disabled: true,
    });
    await user.press(button);
    expect(reloadApp).toHaveBeenCalledTimes(1);
    await act(async () => finishRestart());
  });

  it("keeps recovery actionable after a rejected reload without displaying native error messages", async () => {
    const runtime = await createI18nRuntime({ locale: "en-US" });
    const failure = new Error(
      "private native exception /path/not-product-copy",
    );
    const reloadApp = jest.fn().mockRejectedValue(failure);
    render(
      <I18nProvider runtime={runtime}>
        <MobileLayoutDirectionRecovery
          onLayout={() => undefined}
          reloadApp={reloadApp}
        />
      </I18nProvider>,
    );
    const user = userEvent.setup();
    const button = screen.getByRole("button", {
      name: runtime.t("common:recovery.action"),
    });
    await user.press(button);
    expect(reportMobileActionFailure).toHaveBeenCalledWith(failure, {
      operation: "app.i18n.restart",
    });
    expect(screen.getByText(runtime.t("common:recovery.message"))).toBeTruthy();
    expect(screen.queryByText(failure.message)).toBeNull();
    expect(button.props.accessibilityState).toMatchObject({
      busy: false,
      disabled: false,
    });
    await user.press(button);
    expect(reloadApp).toHaveBeenCalledTimes(2);
  });
});
