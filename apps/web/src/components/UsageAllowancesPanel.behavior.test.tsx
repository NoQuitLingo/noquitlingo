import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { usageApi, type UsageSnapshot } from "@lumoralingo/api";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import { UsageCapabilitiesProvider } from "@lumoralingo/shared";
import { UsageAllowancesPanel } from "./UsageAllowancesPanel";

afterEach(() => vi.restoreAllMocks());
const snapshot: UsageSnapshot = {
  enforcement: "hosted",
  policy_id: "free",
  policy_version: "v1",
  configuration_version: "fixture",
  server_time: "2026-10-30T12:00:00Z",
  email_verified: true,
  company_funded_ai_available: false,
  monetization_enabled: false,
  available_actions: ["wait"],
  shared_budget: { state: "exhausted", pending_remote_work: true },
  limiting_reason: "quota_exhausted",
  concurrency: {
    active_operations: 1,
    max_active_operations: 2,
    active_attempts: 1,
    max_active_attempts: 2,
    active_voice_sessions: 0,
    max_active_voice_sessions: 1,
    queued_jobs: 0,
    max_queued_jobs: 2,
  },
  features: [
    {
      id: "text_ai",
      enabled: true,
      available: false,
      reason: "quota_exhausted",
      allowance: {
        unit: "actions",
        daily: {
          limit: 30,
          used: 5,
          reserved: 2,
          remaining: 23,
          reset_at: "2026-10-31T00:00:00Z",
        },
        monthly: {
          limit: 500,
          used: 45,
          reserved: 2,
          remaining: 453,
          reset_at: "2026-11-01T00:00:00Z",
        },
      },
    },
    { id: "image_generation", enabled: false, available: false },
  ],
};

it("shows used, reserved and remaining allowances, unknown remote work, and explicit refresh without a purchase action", async () => {
  const api = vi.spyOn(usageApi, "getSnapshot").mockResolvedValue(snapshot);
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("account:fixture");
  render(
    <UsageCapabilitiesProvider cache={cache}>
      <UsageAllowancesPanel />
    </UsageCapabilitiesProvider>,
  );
  expect(
    await screen.findByText("Daily: 23 / 30 actions remaining"),
  ).toBeVisible();
  expect(
    screen.getByText("Monthly: 453 / 500 actions remaining"),
  ).toBeVisible();
  expect(screen.getByText("Used 5 · Reserved 2")).toBeVisible();
  expect(screen.getByText("Active AI operations: 1 / 2")).toBeVisible();
  expect(
    screen.getByText(
      "Submitted work is still being checked. Its allowance stays reserved.",
    ),
  ).toBeVisible();
  expect(screen.getByText("Not offered on this server")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Free plan" })).toBeVisible();
  expect(
    screen.queryByRole("button", { name: /upgrade|buy|purchase/i }),
  ).toBeNull();
  api.mockResolvedValue({ ...snapshot, enforcement: "self_hosted" });
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() =>
    expect(screen.queryByRole("heading", { name: "Free plan" })).toBeNull(),
  );
  expect(api).toHaveBeenCalledTimes(2);
});
