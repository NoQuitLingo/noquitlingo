import React from "react";
import {
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { usageApi, type UsageSnapshot } from "@lumoralingo/api";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import { UsageCapabilitiesProvider } from "@lumoralingo/shared";
import { UsageAllowancesPanel } from "./UsageAllowancesPanel";

it("renders audio allowances in seconds and lets the user refresh a failed metadata read", async () => {
  const snapshot: UsageSnapshot = {
    enforcement: "hosted",
    policy_id: "free",
    policy_version: "v1",
    configuration_version: "fixture",
    server_time: "2026-10-30T12:00:00Z",
    email_verified: true,
    company_funded_ai_available: true,
    monetization_enabled: false,
    available_actions: ["wait"],
    shared_budget: { state: "available", pending_remote_work: false },
    concurrency: {
      active_operations: 0,
      max_active_operations: 2,
      active_attempts: 0,
      max_active_attempts: 2,
      active_voice_sessions: 0,
      max_active_voice_sessions: 1,
      queued_jobs: 0,
      max_queued_jobs: 2,
    },
    features: [
      {
        id: "audio_transcription",
        enabled: true,
        available: true,
        allowance: {
          unit: "milliseconds",
          daily: {
            limit: 60_000,
            used: 1_500,
            reserved: 500,
            remaining: 58_000,
            reset_at: "2026-10-31T00:00:00Z",
          },
          monthly: {
            limit: 600_000,
            used: 100_000,
            reserved: 500,
            remaining: 499_500,
            reset_at: "2026-11-01T00:00:00Z",
          },
        },
      },
    ],
  };
  const api = jest
    .spyOn(usageApi, "getSnapshot")
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue(snapshot);
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("account:fixture");
  const view = render(
    <UsageCapabilitiesProvider cache={cache}>
      <UsageAllowancesPanel />
    </UsageCapabilitiesProvider>,
  );
  expect(
    await screen.findByText(
      "AI allowances could not be loaded. Refresh to try again.",
    ),
  ).toBeTruthy();
  fireEvent.press(screen.getByRole("button", { name: "Refresh" }));
  expect(
    await screen.findByText("Daily: 58 / 60 seconds remaining"),
  ).toBeTruthy();
  expect(screen.getByText("Used 1.5 · Reserved 0.5")).toBeTruthy();
  expect(screen.getByRole("header", { name: "Free plan" })).toBeTruthy();
  await waitFor(() => expect(api).toHaveBeenCalledTimes(2));
  view.unmount();
  api.mockRestore();
});
