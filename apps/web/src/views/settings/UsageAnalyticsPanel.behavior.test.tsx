import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebUsageAnalytics } from "../../telemetry/usageAnalytics";
import { UsageAnalyticsPanel } from "./UsageAnalyticsPanel";
import type {
  AnalyticsConfiguration,
  AnalyticsStorage,
} from "@lumoralingo/shared/telemetry";

const config: AnalyticsConfiguration = {
  mode: "cloud",
  backend: "https://service.test/api",
  host: "https://us.i.posthog.com",
  token: `phc_${"t".repeat(32)}`,
  environment: "staging",
  release: "settings-proof",
  recipient: "PostHog (US)",
  privacyNotice: "https://service.test/privacy",
  syntheticAccountIds: [],
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function setup() {
  const values = new Map<string, string>([
    ["user_settings", "functional-preferences"],
    ["learning-journal", "functional-progress"],
  ]);
  const storage: AnalyticsStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
  let sequence = 1;
  const runtime = new WebUsageAnalytics(
    storage,
    () =>
      `00000000-0000-4000-8000-${(sequence++).toString(16).padStart(12, "0")}`,
  );
  const transport = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", transport);
  await runtime.admit(
    {
      mode: "cloud",
      backend: config.backend,
      account: "123",
      admitted: true,
      platform: "web",
      isCurrent: () => true,
    },
    config,
  );
  render(<UsageAnalyticsPanel runtime={runtime} />);
  return { values, storage, runtime, transport };
}

describe("usage analytics settings", () => {
  it("discloses the recipient and changes only local optional consent with explicit user actions", async () => {
    const h = await setup();
    const toggle = screen.getByRole("button", {
      name: "Share usage data",
    });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(
      screen.getByText(/Turning this off deletes unsent analytics/),
    ).toBeVisible();
    expect(
      screen.getByText("Recipient: PostHog (US) (https://us.i.posthog.com)"),
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Privacy notice" }),
    ).toHaveAttribute("href", "https://service.test/privacy");
    await userEvent.click(toggle);
    await waitFor(() =>
      expect(h.runtime.consent.snapshot().collecting).toBe(true),
    );
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(h.runtime.consent.snapshot()).toMatchObject({
      decision: "denied",
      collecting: false,
    });
    expect(h.values.get("user_settings")).toBe("functional-preferences");
    expect(h.values.get("learning-journal")).toBe("functional-progress");
    expect(h.transport).not.toHaveBeenCalled();
    act(() => h.runtime.leave());
  });

  it("keeps the option off and unavailable without a configured admitted runtime", async () => {
    render(<UsageAnalyticsPanel runtime={null} />);
    const toggle = screen.getByRole("button", {
      name: "Share usage data",
    });
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(toggle);
    expect(screen.getByText(/isn’t enabled on this server/)).toBeVisible();
    expect(
      screen.queryByText(/Turning this off deletes unsent analytics/),
    ).toBeNull();
    expect(
      screen.queryByRole("link", { name: "Privacy notice" }),
    ).not.toBeInTheDocument();
  });

  it("reports failed persistence instead of presenting an unsaved grant as enabled", async () => {
    const h = await setup();
    vi.spyOn(h.storage, "setItem").mockImplementation(() => {
      throw new Error("read-only");
    });
    await userEvent.click(
      screen.getByRole("button", { name: "Share usage data" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "could not save your choice",
    );
    expect(
      screen.getByRole("button", { name: "Share usage data" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(h.runtime.consent.snapshot().collecting).toBe(false);
    expect(h.transport).not.toHaveBeenCalled();
    act(() => h.runtime.leave());
  });
});
