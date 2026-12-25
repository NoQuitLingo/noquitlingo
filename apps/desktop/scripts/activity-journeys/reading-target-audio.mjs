import assert from "node:assert/strict";
import { currentActivityFixture } from "./current-activity-fixtures.mjs";
import {
  createFixtureActivityScenario,
  navigateFixture,
  waitForFact,
} from "./journey-helpers.mjs";

const targetId = "00000000-0000-4000-8000-000000000012";
const source = currentActivityFixture.reading.sourceId;
const sentence = currentActivityFixture.reading.sentences[0];
const revision = "a".repeat(64);
const basis = `sha256:${"b".repeat(64)}`;
const task = {
  key: `reading_target:${targetId}`,
  kind: "reading_target",
  item_id: targetId,
  cycle: 0,
  source_id: "book:context-demo",
  unit_id: source,
  eligible: true,
  due_at: null,
  queue_kind: null,
};
const entry = {
  id: "target-entry-1",
  task,
  kind: "word",
  text: "subtle",
  context: sentence,
  sentence_index: 0,
  revision,
};
const primary = {
  sourceId: "web:reading-mode",
  domain: "reading",
  activity: "reading",
};
let writes;
let prepares;
let external;
let startsAcknowledged;

export default createFixtureActivityScenario({
  name: "reading-target-audio",
  startPath: "/nav",
  strictFixtures: true,
  launchEnv: { NOQUITLINGO_DESKTOP_PROTOCOL_REGISTRATION: "false" },
  async bootstrap({ page }) {
    writes = [];
    prepares = 0;
    external = [];
    startsAcknowledged = 0;
    await page.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (
        ["http:", "https:"].includes(url.protocol) &&
        url.origin !== new URL(page.url()).origin &&
        !(
          url.origin === "http://127.0.0.1:8000" &&
          url.pathname.startsWith("/api/")
        )
      ) {
        external.push(`${request.method()} ${url.origin}${url.pathname}`);
        return route.abort("blockedbyclient");
      }
      if (
        url.pathname === "/api/learning/highlight-state" &&
        request.method() === "GET"
      )
        return route.fulfill({
          json: {
            schema_version: 2,
            revision: `v2:sha256:${"0".repeat(64)}`,
            generated_at: "2025-01-01T00:00:00Z",
            wordbook: { words: ["subtle"], phrases: [] },
            unfamiliar: { words: [], phrases: [] },
            mastered: { words: [], phrases: [] },
          },
        });
      if (
        url.pathname === "/api/content/reading/state" &&
        request.method() === "GET"
      )
        return route.fulfill({
          json: {
            requested_source_id: source,
            id: source,
            source_type: "epub",
            core_revision: revision,
            study_highlights: ["subtle"],
            unclear_sentences: [],
            metadata: {},
            reader_bootstrap: {
              schema_version: 1,
              navigation: { previous: null, next: null },
              lookup: { count: 0, capped: false },
              revisions: { core: revision, study: "fixture:1" },
            },
          },
        });
      if (url.pathname === "/api/review/stats" && request.method() === "GET")
        return route.fulfill({ json: {} });
      if (
        url.pathname ===
          `/api/learning/local/prepare/reading-target/${targetId}` &&
        request.method() === "GET"
      ) {
        prepares++;
        return route.fulfill({
          json: {
            protocol_version: 2,
            domain: "reading-target",
            target: targetId,
            content_revision: revision,
            basis,
            data: {
              target: {
                id: targetId,
                source_id: source,
                source_type: "epub",
                sentence_index: 0,
                sentence_text: sentence,
                kind: "word",
                text: "subtle",
              },
              cycle: 0,
              eligible: true,
              attempt: null,
            },
          },
        });
      }
      if (
        [
          "/api/review-workspace/entries",
          "/api/review-workspace/tasks",
        ].includes(url.pathname)
      ) {
        return route.fulfill({
          json: {
            items: url.pathname.endsWith("entries") ? [entry] : [task],
            total_count: 1,
            entry_count: 1,
            eligible_task_count: 1,
            next_cursor: null,
            complete: true,
            version: "fixture-target-v1",
            initials: {},
          },
        });
      }
      if (
        url.pathname === "/api/learning/local/evidence" &&
        request.method() === "POST"
      ) {
        const body = request.postDataJSON();
        if (body.domain === "reading-target") {
          writes.push(body.command.type);
          assert.equal(body.protocol_version, 2);
          assert.equal(body.target, targetId);
          assert.equal(body.content_revision, revision);
          if (!["target.start", "target.help"].includes(body.command.type))
            return route.fulfill({
              status: 400,
              json: { error: "unexpected target command" },
            });
          await route.fulfill({
            json: {
              protocol_version: 2,
              operation_id: body.operation_id,
              domain: body.domain,
              target: body.target,
              content_revision: body.content_revision,
              command_type: body.command.type,
              basis,
              result: {
                attempt_id: body.command.attempt_id,
                evidence_count: body.command.type === "target.start" ? 0 : 1,
                strongest_help: body.command.kind ?? "none",
              },
            },
          });
          if (body.command.type === "target.start") startsAcknowledged++;
          return;
        }
      }
      return route.fallback();
    });
  },
  async prepare({ waitForPrimary }) {
    await waitForPrimary({
      sourceId: "web:nav-dashboard",
      domain: "library",
      activity: "browsing",
    });
  },
  async run(journey) {
    await journey.step({
      id: "open-target-reader",
      label: "Open prepared target chapter",
      intent: "Admit UUID target and show canonical reader.",
      strict: true,
      expect: { capture: "required", primary, coverageGapActive: false },
      async action({ page }) {
        const p = new URLSearchParams({
          source_id: source,
          review_workspace: "1",
          review_unit: source,
          review_task: task.key,
        });
        await navigateFixture(page, `/reading?${p}`);
      },
      async waitUntil({ page, waitForPrimary }) {
        await page
          .getByRole("heading", { name: currentActivityFixture.reading.title })
          .waitFor();
        await page
          .locator('[data-review-sentence-idx="0"]')
          .getByText(sentence, { exact: true })
          .waitFor();
        await waitForPrimary(primary);
        assert.ok(prepares > 0, "No target preparation observed");
        for (let i = 0; i < 100 && !startsAcknowledged; i++)
          await new Promise((resolve) => setTimeout(resolve, 100));
        assert.ok(startsAcknowledged, "No target.start ACK sent");
        await page
          .locator('[data-testid="review-target-continue"]:visible:enabled')
          .waitFor();
      },
    });
    await journey.step({
      id: "lookup-target",
      label: "Open target lookup",
      intent: "Open contextual lookup from canonical reader.",
      strict: true,
      expect: {
        capture: "required",
        primary,
        factTypes: ["reading.lookup_opened.v1"],
        recentItemTypes: ["reading.lookup_opened.v1"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await page.locator('[data-word="subtle"]').first().click();
      },
      async waitUntil({ page, readActivity }) {
        await page.getByRole("dialog", { name: "Lookup subtle" }).waitFor();
        await waitForFact(readActivity, "reading.lookup_opened.v1");
      },
    });
    await journey.step({
      id: "play-pronunciation",
      label: "Play explicit pronunciation",
      intent: "Capture review audio from the real callback.",
      strict: true,
      expect: {
        capture: "required",
        primary,
        factTypes: ["review.audio_played.v1"],
        recentItemTypes: ["review.audio_played.v1"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await page.getByTitle("Play pronunciation").click();
      },
      async waitUntil({ readActivity }) {
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline) {
          const state = await readActivity();
          if (
            state.recentFacts?.some(
              (fact) =>
                fact.type === "review.audio_played.v1" &&
                fact.sourceId === "web:reading-review" &&
                fact.payload?.trigger === "explicit" &&
                fact.payload?.target === "lookup_term" &&
                fact.payload?.reviewItemId === targetId,
            )
          )
            return;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        throw new Error("Missing explicit target lookup pronunciation Fact");
      },
    });
    await journey.step({
      id: "leave-target",
      label: "Leave without completing",
      intent: "Browsing and Back do not complete the target.",
      strict: true,
      expect: { capture: "observe" },
      async action({ page }) {
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: "Back", exact: true }).click();
      },
      async waitUntil({ page }) {
        await page.waitForURL((url) => url.pathname === "/review");
        await new Promise((resolve) => setTimeout(resolve, 500));
        assert.ok(!writes.includes("target.complete"));
        console.log(
          "Target commands:",
          JSON.stringify(writes),
          "External requests blocked:",
          JSON.stringify(external),
        );
      },
    });
  },
});
