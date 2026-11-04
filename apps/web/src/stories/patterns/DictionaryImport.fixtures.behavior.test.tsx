import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import meta, {
  BusyControlsLight,
  FailedRebuildLight,
  RunningProgressLight,
  ScanBlockedLight,
} from "./DictionaryImport.stories";

describe("dictionary import story lifecycle", () => {
  it("retains failed work and source choices through rebuild, then resets", async () => {
    const user = userEvent.setup();
    render(meta.render(FailedRebuildLight.args));

    const phrases = screen.getByRole("checkbox", { name: /Everyday Phrases/ });
    await user.click(phrases);
    await user.click(screen.getByRole("button", { name: "Rebuild" }));

    expect(screen.getByText("Queued")).toBeVisible();
    expect(screen.getByText("Failed")).toBeVisible();
    expect(
      screen.getByText("Everyday Phrases was skipped during this build."),
    ).toBeVisible();
    expect(phrases).not.toBeChecked();
    expect(screen.getByText("rebuild of build001")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect(screen.getByText("Running")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect(screen.getByText("Succeeded")).toBeVisible();
    expect(screen.getByText("Failed")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Reset fixture" }));
    expect(screen.queryByText("Succeeded")).not.toBeInTheDocument();
    expect(screen.getByText("Failed")).toBeVisible();
    expect(phrases).toBeChecked();
  });

  it("holds cancellation until refresh and replays the running fixture on reset", async () => {
    const user = userEvent.setup();
    render(meta.render(RunningProgressLight.args));

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("Cancelling")).toBeVisible();
    expect(screen.queryByText("Cancelled")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect(screen.getByText("Cancelled")).toBeVisible();
    expect(screen.getByRole("button", { name: "Rebuild" })).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "Reset fixture" }));
    expect(screen.getByText("Running")).toBeVisible();
    expect(screen.queryByText("Cancelled")).not.toBeInTheDocument();
  });

  it("keeps busy and validation guards until explicit fixture recovery", async () => {
    const user = userEvent.setup();
    const view = render(meta.render(BusyControlsLight.args));
    const lockedActions = [
      "Scan",
      "Refresh",
      "Build Selected",
      "Cancel",
      "Rebuild",
    ];
    for (const name of lockedActions) {
      expect(screen.getByRole("button", { name })).toBeDisabled();
    }

    await user.click(
      screen.getByRole("button", { name: "Finish pending request" }),
    );
    for (const name of lockedActions) {
      expect(screen.getByRole("button", { name })).toBeEnabled();
    }

    view.rerender(meta.render(ScanBlockedLight.args));
    expect(screen.getByText("Scan found 1 blocking issue.")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Build Selected" }),
    ).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Scan" }));
    expect(
      screen.queryByText("Scan found 1 blocking issue."),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Needs attention: Everyday Phrases")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Build Selected" }),
    ).toBeEnabled();
  });
});
