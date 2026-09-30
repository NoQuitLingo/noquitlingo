import { expect, test } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
  readJsonBody,
} from "./helpers/apiMock";

// Browser navigation/HTTP intent evidence. Managed range amplification and live
// SQL admission are exercised separately by the actual backend route tests.
test("Reading only hints actual forward demands and never warms on open", async ({
  page,
}) => {
  page.on("pageerror", (error) => {
    throw new Error(`Reading browser runtime: ${error.message}`);
  });
  await page.clock.install();
  await installAuthenticatedSession(page);
  const revision = "a".repeat(64);
  const sources = [0, 1, 2].map((index) => `epub:forward-reader:${index}`);
  const titles = ["First chapter", "Second chapter", "Third chapter"];
  const toc = sources.map((source_id, index) => ({
    id: `chapter-${index}`,
    source_id,
    title: titles[index],
  }));
  const reads: Array<{
    source: string;
    previous: string | null;
    revision: string | null;
  }> = [];
  await installStrictApiMock(
    page,
    "Reading forward navigation",
    async (route, url) => {
      const sourceId = url.searchParams.get("source_id") ?? sources[0];
      const index = sources.indexOf(sourceId);
      if (
        ["/api/content/reading/core", "/api/content/reading/state"].includes(
          url.pathname,
        )
      ) {
        expect(index).toBeGreaterThanOrEqual(0);
        const identity = {
          requested_source_id: sourceId,
          id: sourceId,
          source_type: "epub",
          core_revision: revision,
        };
        let payload;
        if (url.pathname.endsWith("/core")) {
          reads.push({
            source: sourceId,
            previous: url.searchParams.get("navigation_from_source_id"),
            revision: url.searchParams.get("navigation_from_revision"),
          });
          const sentences = [
            `${titles[index]} starts with a precise description of the topic.`,
            "Careful reading helps the learner understand each unfamiliar expression.",
          ];
          payload = {
            ...identity,
            title: titles[index],
            full_text: sentences.join(" "),
            sentence_count: sentences.length,
            blocks: sentences.map((text) => ({
              type: "paragraph",
              text,
              sentences: [text],
            })),
            metadata: {
              artifact_key: revision,
              filename: "forward-reader.epub",
              source_item_id: "forward-reader",
              content_profile: "prose",
              progress_unit: "sentence",
              toc,
            },
          };
        } else {
          payload = {
            ...identity,
            study_highlights: [],
            unclear_sentences: [],
            metadata: { resume_anchor: { kind: "sentence", index: 1 } },
            reader_bootstrap: {
              schema_version: 1,
              navigation: { previous: null, next: null },
              lookup: { count: 0, capped: false },
              revisions: { core: revision, study: "content:1" },
            },
          };
        }
        await route.fulfill({
          headers: { "cache-control": "private, no-store" },
          json: payload,
        });
        return true;
      }
      if (url.pathname === "/api/content/progress/resolve") {
        await route.fulfill({
          json: {
            requested_source_id: sourceId,
            source_type: "epub",
            source_id: sourceId,
            anchor: {
              kind: "sentence",
              index: Number(url.searchParams.get("anchor_index")),
            },
            total: 2,
            content_version: revision,
            progress_version: "b".repeat(64),
            progress: {
              source_type: "epub",
              source_id: sourceId,
              anchor: { kind: "sentence", index: 1 },
              is_completed: false,
            },
          },
        });
        return true;
      }
      if (
        ["/api/content/progress", "/api/content/progress/replay"].includes(
          url.pathname,
        )
      ) {
        const body = await readJsonBody<{
          source_id: string;
          anchor: { kind: string; index: number };
        }>(route);
        await route.fulfill({
          json: {
            source_type: "epub",
            ...body,
            updated_at: null,
            is_completed: false,
          },
        });
        return true;
      }
      if (
        [
          "/api/content/activity",
          "/api/sentence-study/prefetch-collocations",
        ].includes(url.pathname)
      ) {
        await route.fulfill({ json: {} });
        return true;
      }
      if (url.pathname === "/api/vocabulary/logs") {
        await route.fulfill({ json: [] });
        return true;
      }
      if (url.pathname === "/api/sentence-study/detect-collocations-batch") {
        const body = await readJsonBody<{ sentences?: string[] }>(route);
        await route.fulfill({
          json: {
            results: Object.fromEntries(
              (body.sentences ?? []).map((sentence) => [sentence, []]),
            ),
          },
        });
        return true;
      }
      if (url.pathname.startsWith("/api/content/catalog/")) {
        await route.fulfill({ json: { items: [] } });
        return true;
      }
      if (url.pathname === "/api/content/units/epub") {
        await route.fulfill({ json: { units: [], toc } });
        return true;
      }
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
      return fulfillNavBootstrapRoute(route, url);
    },
  );

  await page.goto(`/reading?source_id=${encodeURIComponent(sources[0])}`);
  await expect(
    page.getByRole("heading", { name: titles[0], exact: true }),
  ).toBeVisible();
  await page.clock.runFor(1_600);
  expect(reads).toEqual([
    { source: sources[0], previous: null, revision: null },
  ]);
  const navigate = async (index: number) => {
    await page.getByRole("button", { name: /TOC/i }).click();
    await page
      .getByTestId("reading-toc-panel")
      .getByRole("button", { name: new RegExp(`^${titles[index]}`) })
      .click();
    await expect(
      page.getByRole("heading", { name: titles[index], exact: true }),
    ).toBeVisible();
    await page.clock.runFor(1_600);
  };
  await navigate(1);
  await navigate(2);
  await navigate(0);
  await navigate(2);
  expect(reads).toEqual([
    { source: sources[0], previous: null, revision: null },
    { source: sources[1], previous: sources[0], revision },
    { source: sources[2], previous: sources[1], revision },
    { source: sources[0], previous: null, revision: null },
    { source: sources[2], previous: null, revision: null },
  ]);
});
