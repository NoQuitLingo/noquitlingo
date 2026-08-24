import { beforeEach, describe, expect, it } from "vitest";

import {
  clearLearningContextForTest,
  emitLearningContextEvent,
  getLearningContextTransportSnapshot,
  upsertLearningContextSource,
} from "../store";
import {
  CONTEXT_PRODUCER_FRAME_MAX_BYTES,
  validateAndSanitizeContextProducerFrame,
} from "../transport";

describe("LearningContext transport projection", () => {
  beforeEach(() => {
    clearLearningContextForTest();
  });

  it("exposes complete registered sources and canonical events", () => {
    upsertLearningContextSource("web:reading", {
      surface: {
        id: "web:reading",
        platform: "desktop",
        kind: "reading",
        priority: 40,
        updatedAt: "2026-08-24T12:00:00.000Z",
        resource: { type: "article", id: "article-1" },
      },
      role: "primary",
      attention: "focused",
    });
    emitLearningContextEvent({
      id: "lookup-1",
      type: "reading.lookup.v1",
      domain: "reading",
      observedAt: "2026-08-24T12:00:01.000Z",
      sourceId: "web:reading",
      resource: { type: "article", id: "article-1" },
      payload: { term: "dawn" },
    });

    const projection = getLearningContextTransportSnapshot();

    expect(projection.sources).toHaveLength(1);
    expect(projection.sources[0]).toMatchObject({
      ownerId: "web:reading",
      domain: "reading",
      role: "primary",
      attention: "focused",
    });
    expect(projection.recentEvents[0]).toMatchObject({
      id: "lookup-1",
      domain: "reading",
      sourceId: "web:reading",
      observedAt: "2026-08-24T12:00:01.000Z",
    });
  });
});

describe("ContextProducerFrameV1 validation", () => {
  const validFrame = {
    protocolVersion: 1,
    kind: "snapshot",
    producer: {
      id: "desktop-renderer",
      instanceId: "renderer-1",
      platform: "desktop",
    },
    seq: 1,
    sentAt: "2026-08-24T12:00:02.000Z",
    sources: [
      {
        ownerId: "web:reading",
        domain: "reading",
        role: "primary",
        attention: "focused",
        updatedAt: "2026-08-24T12:00:00.000Z",
        surface: {
          id: "web:reading",
          platform: "desktop",
          kind: "reading",
          priority: 40,
          updatedAt: "2026-08-24T12:00:00.000Z",
          resource: { type: "article", id: "article-1" },
        },
      },
    ],
    recentEvents: [
      {
        id: "lookup-1",
        type: "reading.lookup.v1",
        domain: "reading",
        observedAt: "2026-08-24T12:00:01.000Z",
        sourceId: "web:reading",
        resource: { type: "article", id: "article-1" },
        payload: { term: "dawn", accessToken: "must-drop" },
      },
    ],
  } as const;

  it("accepts a bounded snapshot and reports sanitizer drops", () => {
    const result = validateAndSanitizeContextProducerFrame(validFrame);

    expect(result.ok).toBe(true);
    if (!result.ok || result.frame.kind !== "snapshot") return;
    expect(result.frame.sources[0]?.domain).toBe("reading");
    expect(result.frame.recentEvents[0]?.payload).toEqual({ term: "dawn" });
    expect(result.droppedFieldCount).toBe(1);
  });

  it("fails closed for protocol, sequence, event-version, and size violations", () => {
    expect(
      validateAndSanitizeContextProducerFrame({
        ...validFrame,
        protocolVersion: 2,
      }),
    ).toMatchObject({ ok: false, reason: "unsupported_protocol" });
    expect(
      validateAndSanitizeContextProducerFrame({ ...validFrame, seq: 0 }),
    ).toMatchObject({ ok: false, reason: "invalid_frame" });
    expect(
      validateAndSanitizeContextProducerFrame({
        ...validFrame,
        diagnostics: { droppedFieldCount: "1" },
      }),
    ).toMatchObject({ ok: false, reason: "invalid_frame" });
    expect(
      validateAndSanitizeContextProducerFrame({
        ...validFrame,
        producer: { ...validFrame.producer, version: { unsafe: true } },
      }),
    ).toMatchObject({ ok: false, reason: "invalid_frame" });
    expect(
      validateAndSanitizeContextProducerFrame({
        ...validFrame,
        recentEvents: [
          { ...validFrame.recentEvents[0], type: "button_clicked" },
        ],
      }),
    ).toMatchObject({ ok: false, reason: "invalid_frame" });
    expect(
      validateAndSanitizeContextProducerFrame({
        ...validFrame,
        padding: "x".repeat(CONTEXT_PRODUCER_FRAME_MAX_BYTES),
      }),
    ).toMatchObject({ ok: false, reason: "frame_too_large" });
  });
});
