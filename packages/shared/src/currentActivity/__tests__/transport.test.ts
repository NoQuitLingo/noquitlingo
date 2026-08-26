import { describe, expect, it } from "vitest";

import {
  ACTIVITY_PRODUCER_FRAME_MAX_BYTES,
  validateAndSanitizeActivityProducerFrame,
} from "../transport";

const validFrame = () => ({
  protocolVersion: 1,
  producer: {
    id: "desktop-renderer",
    instanceId: "instance-1",
    platform: "desktop",
  },
  seq: 1,
  sentAt: "2026-08-24T00:00:00.000Z",
  kind: "snapshot",
  sources: [
    {
      ownerId: "web:reading",
      contribution: {
        id: "web:reading",
        platform: "web",
        domain: "reading",
        activity: "reading",
        priority: 40,
        updatedAt: "2026-08-24T00:00:00.000Z",
      },
      role: "primary",
      attention: "focused",
      updatedAt: "2026-08-24T00:00:00.000Z",
    },
  ],
  recentFacts: [
    {
      id: "fact-1",
      type: "reading.lookup_opened.v1",
      domain: "reading",
      sourceId: "web:reading",
      occurredAt: "2026-08-24T00:00:00.000Z",
      projection: "recent_action",
      payload: {
        accessToken: "drop-me",
        refresh_token: "drop-me-too",
        clientSecret: "drop-this-secret",
        providerError: "provider request leaked",
        provider_error: "provider request leaked again",
        providerMessage: "backend details leaked",
        safe: true,
      },
    },
  ],
});

describe("Activity producer transport", () => {
  it("accepts, sanitizes, and preserves the clean-cut fact contract", () => {
    const result = validateAndSanitizeActivityProducerFrame(validFrame());
    expect(result.ok).toBe(true);
    if (!result.ok || result.frame.kind !== "snapshot") return;
    expect(result.frame.recentFacts[0]?.payload).toEqual({ safe: true });
    expect(result.droppedFieldCount).toBeGreaterThan(0);
  });

  it("rejects legacy recentEvents frames and Behavior dispositions", () => {
    const legacyFrame = validFrame() as Record<string, unknown>;
    delete legacyFrame.recentFacts;
    legacyFrame.recentEvents = [];
    expect(validateAndSanitizeActivityProducerFrame(legacyFrame)).toEqual(
      expect.objectContaining({ ok: false, reason: "invalid_frame" }),
    );

    const legacyFact = validFrame();
    const fact = legacyFact.recentFacts[0] as Record<string, unknown>;
    delete fact.projection;
    fact.disposition = "recent_behavior";
    expect(validateAndSanitizeActivityProducerFrame(legacyFact)).toEqual(
      expect.objectContaining({ ok: false, reason: "invalid_frame" }),
    );
  });

  it("rejects unsupported versions and oversized payloads", () => {
    expect(
      validateAndSanitizeActivityProducerFrame({
        ...validFrame(),
        protocolVersion: 2,
      }),
    ).toEqual(
      expect.objectContaining({ ok: false, reason: "unsupported_protocol" }),
    );
    expect(
      validateAndSanitizeActivityProducerFrame({
        ...validFrame(),
        padding: "x".repeat(ACTIVITY_PRODUCER_FRAME_MAX_BYTES),
      }),
    ).toEqual(
      expect.objectContaining({ ok: false, reason: "frame_too_large" }),
    );
  });
});
