import { expect, type Route } from "@playwright/test";
import type { LearningSnapshot } from "@lumoralingo/api";

/** Backend study preparation/receipt envelopes, not a seeded local Subject. */
export function createStudyPreparation(
  sourceId: string,
  revision: string,
  total: number,
  currentIndex = 0,
) {
  const studied = new Map<number, "clear" | "unclear">(
    Array.from(
      { length: currentIndex },
      (_, index) => [index, "clear"] as const,
    ),
  );
  let basisSequence = 1;
  const basis = () => `sha256:${basisSequence.toString(16).padStart(64, "0")}`;
  const progress = () => ({
    source_id: sourceId,
    studied_count: studied.size,
    clear_count: [...studied.values()].filter((value) => value === "clear")
      .length,
    unclear_count: [...studied.values()].filter((value) => value === "unclear")
      .length,
    current_index: currentIndex,
  });
  const highlights = () => ({
    word_clicks: [],
    phrase_clicks: [],
    unclear_sentences: [],
    studied_count: studied.size,
    clear_count: progress().clear_count,
  });
  const data = () => ({
    progress: progress(),
    studied_indexes: [...studied.keys()],
    studied_responses: Object.fromEntries(studied),
    highlights: highlights(),
    source_type: sourceId.split(":")[0],
    sentence_total: total,
  });
  return {
    snapshot(): LearningSnapshot {
      return {
        protocol_version: 1,
        domain: "study",
        target: sourceId,
        basis: basis(),
        content_revision: revision,
        data: data(),
      };
    },
    async fulfillReceipt(route: Route) {
      expect(route.request().method()).toBe("POST");
      const body = route.request().postDataJSON();
      expect(body).toMatchObject({
        protocol_version: 1,
        domain: "study",
        target: sourceId,
        content_revision: revision,
      });
      expect(body.operation_id).toMatch(/^[a-f0-9-]{36}$/);
      expect(body.basis).toMatch(/^(sha256:[a-f0-9]{64}|after:[a-f0-9-]{36})$/);
      expect(body.command.type).toBe("study.record");
      const record = body.command.value;
      expect(record.source_id).toBe(sourceId);
      expect(record.sentence_index).toBeGreaterThanOrEqual(0);
      expect(record.sentence_index).toBeLessThan(total);
      expect(["clear", "unclear"]).toContain(record.initial_response);
      studied.set(record.sentence_index, record.initial_response);
      currentIndex = Math.max(currentIndex, record.sentence_index + 1);
      basisSequence++;
      await route.fulfill({
        json: {
          protocol_version: 1,
          operation_id: body.operation_id,
          domain: "study",
          target: sourceId,
          content_revision: revision,
          command_type: body.command.type,
          basis: basis(),
          result: { success: true, ...data() },
        },
      });
      return record as Record<string, unknown>;
    },
  };
}
