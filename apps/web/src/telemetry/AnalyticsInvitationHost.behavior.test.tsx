import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import {
  UsageAnalytics,
  type AnalyticsConfiguration,
} from "@noquitlingo/shared/telemetry";
import { AnalyticsInvitationHost } from "./AnalyticsInvitationHost";
import { webUsageActivity } from "./invitationActivity";
import { webAudioOwnership } from "../services/WebAudioOwnership";
import { ToastProvider } from "../components/ui/Toast";

const state = vi.hoisted(() => ({ runtime: null as UsageAnalytics | null }));
vi.mock("./usageAnalytics", () => ({
  peekWebUsageAnalytics: () => state.runtime,
}));
const releases: Array<() => void> = [];
const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
const configuration: AnalyticsConfiguration = {
  mode: "cloud",
  backend: "https://service.test",
  host: "https://analytics.test",
  token: `phc_${"t".repeat(32)}`,
  environment: "staging",
  release: "test.1",
  recipient: "Test recipient",
  privacyNotice: "https://service.test/privacy",
  syntheticAccountIds: [],
};
const admission = {
  mode: "cloud" as const,
  backend: configuration.backend,
  account: "a",
  admitted: true,
  platform: "web" as const,
  isCurrent: () => true,
};
afterEach(() => {
  cleanup();
  releases
    .splice(0)
    .reverse()
    .forEach((release) => release());
  state.runtime?.leave();
  state.runtime = null;
  webUsageActivity.setVisible(false);
  webAudioOwnership.retireActive();
  if (originalLocks) Object.defineProperty(navigator, "locks", originalLocks);
  else Reflect.deleteProperty(navigator, "locks");
});

async function setup() {
  const values = new Map<string, string>();
  const loadAdapter = vi.fn();
  const runtime = new UsageAnalytics({
    storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => {
        values.set(key, value);
      },
      removeItem: (key) => {
        values.delete(key);
      },
    },
    randomUUID: () => "00000000-0000-4000-8000-000000000001",
    loadAdapter,
  });
  state.runtime = runtime;
  await runtime.admit(admission, configuration);
  runtime.invitation.observeInterval({
    elapsedMs: 10_800_000,
    foregroundActiveMs: 10_800_000,
    audioPlayingMs: 0,
  });
  releases.push(webUsageActivity.bind(runtime.createActiveUse(() => true)));
  webUsageActivity.setVisible(true);
  let held = false;
  const request = vi.fn(
    async (
      _name: string,
      _options: unknown,
      callback: (lock: unknown) => Promise<void>,
    ) => {
      if (held) return callback(null);
      held = true;
      try {
        await callback({});
      } finally {
        held = false;
      }
    },
  );
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: { request },
  });
  render(
    <ToastProvider>
      <AnalyticsInvitationHost />
    </ToastProvider>,
  );
  return { runtime, loadAdapter, held: () => held };
}

it("waits for a safe stop, holds the cross-tab lock through the choice, and does not ask again", async () => {
  const h = await setup();
  await vi.dynamicImportSettled();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  act(() => {
    releases.push(webUsageActivity.beginStoppingPoint(() => true));
  });
  expect(
    await screen.findByRole("dialog", { name: "Help improve NoQuitLingo" }),
  ).toBeVisible();
  expect(h.held()).toBe(true);
  expect(
    screen.getByText(
      "We won't send your reading content, audio, or AI conversations.",
    ),
  ).toBeVisible();
  expect(screen.getByRole("link", { name: "Privacy notice" })).toHaveAttribute(
    "href",
    configuration.privacyNotice,
  );
  await userEvent.click(screen.getByRole("button", { name: "No thanks" }));
  await waitFor(() => expect(h.held()).toBe(false));
  expect(h.runtime.consent.snapshot().decision).toBe("denied");
  act(() => {
    webUsageActivity.setVisible(false);
    webUsageActivity.setVisible(true);
  });
  await vi.dynamicImportSettled();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(h.loadAdapter).not.toHaveBeenCalled();
});

it("releases the invitation lock on Escape without recording a decline", async () => {
  const h = await setup();
  act(() => {
    releases.push(webUsageActivity.beginStoppingPoint(() => true));
  });
  await screen.findByRole("dialog", { name: "Help improve NoQuitLingo" });
  await userEvent.keyboard("{Escape}");

  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await waitFor(() => expect(h.held()).toBe(false));
  expect(h.runtime.consent.snapshot().decision).toBe("unset");
  expect(h.loadAdapter).not.toHaveBeenCalled();
});

it("does not interrupt playback and closes a pending popup on an account change", async () => {
  const h = await setup();
  const audio = webUsageActivity.observeAudio(
    () => null,
    () => true,
  );
  releases.push(audio.dispose);
  act(() => {
    releases.push(webUsageActivity.beginStoppingPoint(() => true));
    audio.status(true);
  });
  await vi.dynamicImportSettled();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  act(() => audio.status(false, true));
  await vi.dynamicImportSettled();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  act(() => audio.status(false, false));
  await screen.findByRole("dialog");
  await act(async () => {
    await h.runtime.admit({ ...admission, account: "b" }, configuration);
  });
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(h.runtime.consent.snapshot().decision).toBe("unset");
  expect(h.loadAdapter).not.toHaveBeenCalled();
});

it("leaves automatic invitations off without the cross-tab locking capability", async () => {
  const h = await setup();
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: undefined,
  });
  act(() => {
    releases.push(webUsageActivity.beginStoppingPoint(() => true));
  });
  await vi.dynamicImportSettled();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(h.runtime.invitation.eligible).toBe(true);
});
