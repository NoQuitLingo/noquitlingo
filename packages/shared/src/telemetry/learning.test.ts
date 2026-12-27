import { describe, expect, it, vi } from "vitest";
import { AnalyticsConsent, type AnalyticsContext } from "./consent";
import { AnalyticsInvitation, INVITATION_ACTIVE_MS } from "./invitation";
import { LearningAnalytics } from "./learning";
import type { AnalyticsMilestone, AnalyticsStorage } from "./contracts";

function storage() {
  const values = new Map<string, string>();
  const disk: AnalyticsStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: vi.fn((key, value) => {
      values.set(key, value);
    }),
    removeItem: (key) => {
      values.delete(key);
    },
  };
  return { disk, values };
}

describe("local invitation total", () => {
  it("counts overlap once, checkpoints infrequently and restores no overnight activity", () => {
    const { disk } = storage();
    let invitation = new AnalyticsInvitation(disk);
    for (let i = 0; i < 120; i++)
      invitation.observeInterval({
        elapsedMs: 500,
        foregroundActiveMs: 500,
        audioPlayingMs: 500,
      });
    expect(disk.setItem).toHaveBeenCalledTimes(1);
    invitation = new AnalyticsInvitation(disk);
    invitation.observeInterval({
      elapsedMs: 24 * 60 * 60_000,
      foregroundActiveMs: 0,
      audioPlayingMs: 0,
    });
    expect(invitation.eligible).toBe(false);
    // The prior minute was a union, not two minutes. Paused/idle time contributes zero.
    invitation.observeInterval({
      elapsedMs: INVITATION_ACTIVE_MS - 60_001,
      foregroundActiveMs: 0,
      audioPlayingMs: INVITATION_ACTIVE_MS - 60_001,
    });
    expect(invitation.eligible).toBe(false);
    invitation.observeInterval({
      elapsedMs: 1,
      foregroundActiveMs: 1,
      audioPlayingMs: 1,
    });
    expect(invitation.eligible).toBe(true);
    const writes = vi.mocked(disk.setItem).mock.calls.length;
    invitation.observeInterval({
      elapsedMs: 60_000,
      foregroundActiveMs: 60_000,
      audioPlayingMs: 0,
    });
    expect(disk.setItem).toHaveBeenCalledTimes(writes);
    expect(invitation.counting).toBe(false);
  });

  it("offers only at a visible safe stop and persists once before presenting", () => {
    const { disk } = storage();
    const invitation = new AnalyticsInvitation(disk);
    invitation.observeInterval({
      elapsedMs: INVITATION_ACTIVE_MS,
      foregroundActiveMs: INVITATION_ACTIVE_MS,
      audioPlayingMs: 0,
    });
    const safe = {
      visible: true,
      naturalStop: true,
      playing: false,
      allowedContext: true,
      hasDecision: false,
    };
    for (const override of [
      { visible: false },
      { naturalStop: false },
      { playing: true },
      { allowedContext: false },
      { hasDecision: true },
    ]) {
      expect(invitation.claimOffer({ ...safe, ...override })).toBe(false);
    }
    expect(invitation.claimOffer(safe)).toBe(true);
    expect(new AnalyticsInvitation(disk).claimOffer(safe)).toBe(false);
    expect(invitation.counting).toBe(false);
  });

  it("keeps a decision sticky across another owner's stale checkpoints and claim", () => {
    const { disk, values } = storage();
    const first = new AnalyticsInvitation(disk);
    const stale = new AnalyticsInvitation(disk);
    first.suppress();
    stale.observeInterval({
      elapsedMs: INVITATION_ACTIVE_MS,
      foregroundActiveMs: INVITATION_ACTIVE_MS,
      audioPlayingMs: 0,
    });
    expect(
      stale.claimOffer({
        visible: true,
        naturalStop: true,
        playing: false,
        allowedContext: true,
        hasDecision: false,
      }),
    ).toBe(false);
    expect(new AnalyticsInvitation(disk).counting).toBe(false);

    // A legacy stored decision is promoted to the independently sticky marker.
    values.clear();
    values.set(
      "noquitlingo:analytics:invitation:v1",
      JSON.stringify({
        version: 1,
        activeMs: 0,
        offered: true,
      }),
    );
    new AnalyticsInvitation(disk);
    values.set(
      "noquitlingo:analytics:invitation:v1",
      JSON.stringify({
        version: 1,
        activeMs: 0,
        offered: false,
      }),
    );
    expect(new AnalyticsInvitation(disk).counting).toBe(false);
  });

  it("fails closed on corrupt/unwritable state and retires prompts after a Settings choice", () => {
    const { disk, values } = storage();
    const invitation = new AnalyticsInvitation(disk);
    invitation.observeInterval({
      elapsedMs: 1,
      foregroundActiveMs: 2,
      audioPlayingMs: 0,
    });
    expect(disk.setItem).not.toHaveBeenCalled();
    invitation.suppress();
    expect(new AnalyticsInvitation(disk).counting).toBe(false);
    const key = [...values.keys()][0];
    values.set(key, '{"version":1,"activeMs":-1,"offered":false}');
    expect(new AnalyticsInvitation(disk).counting).toBe(false);
    values.clear();
    const unavailable = new AnalyticsInvitation(disk);
    vi.mocked(disk.setItem).mockImplementation(() => {
      throw new Error("unwritable");
    });
    unavailable.observeInterval({
      elapsedMs: INVITATION_ACTIVE_MS,
      foregroundActiveMs: INVITATION_ACTIVE_MS,
      audioPlayingMs: 0,
    });
    expect(unavailable.eligible).toBe(false);
  });
});

describe("versioned post-consent learning definition", () => {
  async function setup() {
    const { disk } = storage();
    const events: AnalyticsMilestone[] = [];
    let sequence = 1;
    const randomUUID = () =>
      `00000000-0000-4000-8000-${(sequence++).toString(16).padStart(12, "0")}`;
    const consent = new AnalyticsConsent({
      storage: disk,
      randomUUID,
      loadAdapter: async () => ({
        createPostHogAdapter: () => ({
          capture: (event) => {
            events.push(event);
            return true;
          },
          flush: async () => {},
          discard: () => true,
          status: () => ({ active: true, dropped: 0, transportFailures: 0 }),
        }),
      }),
    });
    const context: AnalyticsContext = {
      mode: "cloud",
      account: "account-123",
      backend: "https://service.test",
      synthetic: false,
      isCurrent: () => true,
      destination: {
        host: "https://us.i.posthog.com",
        token: `phc_${"t".repeat(32)}`,
      },
      metadata: { platform: "web", environment: "staging", release: "test.1" },
    };
    const learning = new LearningAnalytics(consent, randomUUID);
    await consent.enter(context);
    return { consent, events, learning, context };
  }

  it("does not backfill and qualifies only once after 60s reading, 30s listening or completion", async () => {
    const { consent, events, learning } = await setup();
    expect(learning.start("reading")).toBeNull();
    expect(events).toEqual([]);
    await consent.choose("granted");
    const reading = learning.start("reading")!;
    learning.ready(reading);
    learning.ready(reading);
    learning.active(reading, 59_999);
    expect(events.map((e) => e.event)).toEqual([
      "reading_opened",
      "reading_ready",
    ]);
    learning.active(reading, 1);
    learning.active(reading, 60_000);
    const listening = learning.start("podcast")!;
    learning.ready(listening);
    learning.active(listening, 29_999);
    expect(events.filter((e) => e.event === "listening_engaged")).toHaveLength(
      0,
    );
    learning.active(listening, 1);
    const study = learning.start("study")!;
    learning.complete(study);
    learning.complete(study);
    expect(events.map((e) => e.event)).toEqual([
      "reading_opened",
      "reading_ready",
      "reading_engaged",
      "learning_visit_qualified",
      "listening_requested",
      "listening_started",
      "listening_engaged",
      "study_activity_completed",
    ]);
    expect(new Set(events.map((e) => e.visitId)).size).toBe(1);
    learning.beginVisit();
    const review = learning.start("review")!;
    learning.complete(review);
    expect(
      events.filter((e) => e.event === "learning_visit_qualified"),
    ).toHaveLength(2);
    expect(events.at(-1)!.visitId).not.toBe(events[0].visitId);
    learning.dispose();
  });

  it("retires late callbacks on replacement, stop, revocation and same-account re-grant", async () => {
    const { consent, events, learning, context } = await setup();
    await consent.choose("granted");
    const old = learning.start("audiobook")!;
    const current = learning.start("audiobook")!;
    learning.ready(old);
    learning.stop(current);
    learning.ready(current);
    const pending = learning.start("study")!;
    await consent.choose("denied");
    await consent.enter(context);
    await consent.choose("granted");
    learning.complete(pending);
    expect(events.map((e) => e.event)).toEqual([
      "listening_requested",
      "listening_requested",
    ]);
    learning.dispose();
  });
});
