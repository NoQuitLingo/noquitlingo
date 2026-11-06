import { afterEach, expect, it, vi } from "vitest";
import { UsageActivityBridge } from "./activity";
import type { AnalyticsMilestone } from "./contracts";

afterEach(() => vi.restoreAllMocks());
import { UsageAnalytics } from "./usageAnalytics";
import { INVITATION_ACTIVE_MS } from "./invitation";
import type {
  AnalyticsConfiguration,
  AnalyticsAdmission,
} from "./configuration";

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
const admission: AnalyticsAdmission = {
  mode: "cloud",
  backend: configuration.backend,
  account: "account-a",
  admitted: true,
  platform: "web",
  isCurrent: () => true,
};
const safe = { visible: true, naturalStop: true, playing: false };

function harness() {
  const values = new Map<string, string>();
  const loadAdapter = vi.fn();
  let sequence = 0;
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
    randomUUID: () =>
      `00000000-0000-4000-8000-${(++sequence).toString().padStart(12, "0")}`,
    loadAdapter,
  });
  runtime.invitation.observeInterval({
    elapsedMs: INVITATION_ACTIVE_MS,
    foregroundActiveMs: INVITATION_ACTIVE_MS,
    audioPlayingMs: 0,
  });
  return { runtime, values, loadAdapter };
}

it("requires admitted consent context and consumes the offer before presentation", async () => {
  const { runtime, loadAdapter } = harness();
  expect(runtime.claimInvitation(safe)).toBeNull();
  await runtime.admit(admission, configuration);
  expect(runtime.claimInvitation({ ...safe, playing: true })).toBeNull();
  const offer = runtime.claimInvitation(safe)!;
  expect(offer).toMatchObject({ recipient: "Test recipient" });
  expect(runtime.claimInvitation(safe)).toBeNull();
  expect(await offer.choose("denied")).toBe(true);
  expect(runtime.consent.snapshot().decision).toBe("denied");
  expect(await offer.choose("granted")).toBe(false);
  expect(loadAdapter).not.toHaveBeenCalled();
});

it("cannot apply an old popup choice to a successor account or renewed admission", async () => {
  const { runtime, loadAdapter } = harness();
  await runtime.admit(admission, configuration);
  const offer = runtime.claimInvitation(safe)!;
  await runtime.admit({ ...admission, account: "account-b" }, configuration);
  expect(offer.isCurrent()).toBe(false);
  expect(await offer.choose("granted")).toBe(false);
  expect(runtime.consent.snapshot().decision).toBe("unset");
  await runtime.admit(admission, configuration);
  expect(await offer.choose("granted")).toBe(false);
  expect(loadAdapter).not.toHaveBeenCalled();
});

it("rejects an expired popup without waiting for a rendered auth update", async () => {
  const { runtime, loadAdapter } = harness();
  let current = true;
  await runtime.admit(
    { ...admission, isCurrent: () => current },
    configuration,
  );
  const offer = runtime.claimInvitation(safe)!;
  current = false;
  expect(offer.isCurrent()).toBe(false);
  expect(await offer.choose("granted")).toBe(false);
  expect(loadAdapter).not.toHaveBeenCalled();
});

async function learningHarness() {
  const { runtime, loadAdapter } = harness();
  const events: AnalyticsMilestone[] = [];
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  loadAdapter.mockResolvedValue({
    createPostHogAdapter: () => ({
      capture: (event: AnalyticsMilestone) => {
        events.push(event);
        return true;
      },
      flush: async () => {},
      discard: () => true,
      status: () => ({ active: true, dropped: 0, transportFailures: 0 }),
    }),
  });
  await runtime.admit(admission, configuration);
  await runtime.choose("granted");
  const bridge = new UsageActivityBridge(() => now);
  bridge.setVisible(true);
  bridge.bind(
    runtime.createActiveUse(() => true),
    runtime.learning,
  );
  return {
    runtime,
    bridge,
    events,
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

it("measures post-consent reading independently of the finished invitation, only after its own readiness", async () => {
  const h = await learningHarness();
  expect(h.runtime.invitation.counting).toBe(false);
  h.bridge.beginAttempt("reading", () => true);
  h.advance(120_000);
  const unrelated = h.bridge.beginForeground(() => true, "study");
  unrelated.ready();
  h.advance(30_000);
  unrelated.dispose();
  expect(h.events.map((event) => event.event)).toEqual(["reading_opened"]);
  const reading = h.bridge.beginForeground(() => true);
  reading.ready();
  h.advance(30_000);
  reading.interact();
  expect(h.events.map((event) => event.event)).toEqual([
    "reading_opened",
    "reading_ready",
  ]);
  h.advance(30_000);
  reading.dispose();
  expect(h.events.map((event) => event.event)).toEqual([
    "reading_opened",
    "reading_ready",
    "reading_engaged",
    "learning_visit_qualified",
  ]);
  expect(h.runtime.learning.needsActiveTime).toBe(false);
  h.runtime.leave();
});

it("counts only fresh actual audio per observed foreground visit and never replays accepted completions", async () => {
  const h = await learningHarness();
  let actualPlayingMs = 500_000;
  h.bridge.beginAttempt("podcast", () => true);
  const audio = h.bridge.observeAudio(
    () => ({
      epoch: "live",
      sampledAtMs: 1_000_000 + h.now(),
      actualPlayingMs,
    }),
    () => true,
    "podcast",
  );
  h.advance(20_000);
  actualPlayingMs += 20_000;
  audio.status(false, true);
  expect(h.events.map((event) => event.event)).toEqual(["listening_requested"]);
  audio.status(true);
  audio.status(false);
  const intensiveStudy = h.bridge.beginForeground(() => true, "podcast");
  intensiveStudy.ready();
  h.advance(30_000);
  intensiveStudy.interact();
  h.advance(30_000);
  intensiveStudy.dispose();
  expect(h.events.some((event) => event.event === "listening_engaged")).toBe(
    false,
  );
  audio.status(true);
  h.advance(29_999);
  actualPlayingMs += 29_999;
  audio.checkpoint();
  expect(h.events.some((event) => event.event === "listening_engaged")).toBe(
    false,
  );
  h.advance(1);
  actualPlayingMs++;
  audio.checkpoint();
  const qualified = () =>
    h.events.filter((event) => event.event === "learning_visit_qualified");
  expect(qualified()).toHaveLength(1);
  const firstVisit = qualified()[0].visitId;
  h.bridge.setVisible(false);
  h.advance(100_000);
  actualPlayingMs += 100_000;
  h.bridge.setVisible(true);
  expect(qualified()).toHaveLength(1);
  h.advance(29_999);
  actualPlayingMs += 29_999;
  audio.checkpoint();
  expect(qualified()).toHaveLength(1);
  h.advance(1);
  actualPlayingMs++;
  audio.checkpoint();
  expect(qualified()).toHaveLength(2);
  expect(qualified()[1].visitId).not.toBe(firstVisit);
  const review = h.bridge.beginAttempt("review", () => true);
  review.complete();
  review.complete();
  h.bridge.setVisible(false);
  h.bridge.setVisible(true);
  review.complete();
  expect(
    h.events.filter((event) => event.event === "study_activity_completed"),
  ).toHaveLength(1);
  expect(qualified()).toHaveLength(2);
  h.runtime.leave();
});
