import { expect, test } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  fulfillReadingBookRoute,
  installAuthenticatedSession,
  installStrictApiMock,
  readJsonBody,
} from "./helpers/apiMock";
import {
  learningProtocol,
  studyData,
  fulfillIdleInteractionRoute,
  fulfillActivityReceipt,
  readingUnits,
} from "./helpers/interactionLocalData";
import {
  retainedReadingHeaders,
  readRetainedContent,
} from "./helpers/retainedContent";

// Browser navigation/HTTP intent evidence. Managed range amplification and live
// SQL admission are exercised separately by the actual backend route tests.
// Retired: "never warms on open" belonged to disposable content. The attested
// owner may now prepare the active root and its next two contiguous positions;
// that work must never impersonate a foreground forward-navigation demand.
test("Reading only hints actual forward demands and bounds retained preparation", async ({
  page,
}) => {
  page.on("pageerror", (error) => {
    throw new Error(`Reading browser runtime: ${error.message}`);
  });
  await page.clock.install();
  await installAuthenticatedSession(page);
  const revision = "a".repeat(64);
  const sources = [0, 1, 2, 3].map((index) => `epub:forward-reader:${index}`);
  const titles = [
    "First chapter",
    "Second chapter",
    "Third chapter",
    "Distant chapter",
  ];
  let activeIndex = 0;
  let forwardDemand: { source: string; previous: string } | null = null;
  const learning = learningProtocol(
    sources.map((target) => ({
      domain: "study" as const,
      target,
      data: studyData(target, 2),
      commands: ["reading.lookup"],
    })),
  );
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
      if (
        await fulfillReadingBookRoute(
          route,
          url,
          "forward-reader",
          "Forward reader",
        )
      )
        return true;
      if (await learning.handler(route, url)) return true;
      const method = route.request().method();
      const sourceId = url.searchParams.get("source_id") ?? sources[0];
      const index = sources.indexOf(sourceId);
      if (
        ["/api/content/reading/core", "/api/content/reading/state"].includes(
          url.pathname,
        ) &&
        method === "GET"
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
          const read = {
            source: sourceId,
            previous: url.searchParams.get("navigation_from_source_id"),
            revision: url.searchParams.get("navigation_from_revision"),
          };
          if (read.previous !== null) {
            expect(
              forwardDemand,
              "only an actual adjacent forward gesture can authorize a hint",
            ).not.toBeNull();
            expect(read).toEqual({ ...forwardDemand, revision });
          } else {
            expect(read.revision).toBeNull();
          }
          reads.push(read);
          const sentences = [
            `${titles[index]} starts with a precise description of the topic.`,
            "Careful reading helps the learner understand each unfamiliar expression.",
          ];
          payload = {
            ...identity,
            title: titles[index],
            full_text: sentences.join(" "),
            sentence_count: sentences.length,
            ...(url.searchParams.get("include_sentences") === "true"
              ? { sentences: sentences.map((text, index) => ({ text, index })) }
              : {}),
            blocks: sentences.map((text) => ({
              type: "paragraph",
              text,
              sentences: [text],
            })),
            metadata: {
              artifact_key: revision,
              document_revision: revision,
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
          headers: url.pathname.endsWith("/core")
            ? retainedReadingHeaders(
                sourceId,
                revision,
                url.searchParams.get("include_sentences") === "true",
              )
            : { "cache-control": "private, no-store" },
          json: payload,
        });
        return true;
      }
      if (
        url.pathname === "/api/content/progress/resolve" &&
        method === "GET"
      ) {
        expect(index).toBeGreaterThanOrEqual(0);
        await route.fulfill({
          json: {
            requested_source_id: sourceId,
            source_type: "epub",
            source_id: sourceId,
            document_revision: revision,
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
              document_revision: revision,
              anchor: { kind: "sentence", index: 1 },
              is_completed: false,
            },
          },
        });
        return true;
      }
      if (url.pathname === "/api/content/progress" && method === "GET") {
        expect(index).toBeGreaterThanOrEqual(0);
        await route.fulfill({
          json: {
            source_type: "epub",
            source_id: sourceId,
            document_revision: revision,
            anchor: { kind: "sentence", index: 1 },
            updated_at: null,
            is_completed: false,
          },
        });
        return true;
      }
      if (
        url.pathname === "/api/content/progress/replay" &&
        method === "POST"
      ) {
        const body = await readJsonBody<{
          source_id: string;
          document_revision: string;
          write_id: string;
          anchor: { kind: string; index: number };
        }>(route);
        expect(sources).toContain(body.source_id);
        expect(body.document_revision).toBe(revision);
        expect(body.write_id).toBeTruthy();
        await route.fulfill({
          json: {
            source_type: "epub",
            source_id: body.source_id,
            document_revision: revision,
            anchor: body.anchor,
            updated_at: null,
            is_completed: false,
          },
        });
        return true;
      }
      if (url.pathname === "/api/content/activity") {
        await fulfillActivityReceipt(route);
        return true;
      }
      if (url.pathname === "/api/sentence-study/prefetch-collocations") {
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
      if (
        [
          "/api/content/catalog/epub",
          "/api/content/catalog/plain_text",
        ].includes(url.pathname) &&
        method === "GET"
      ) {
        await route.fulfill({ json: { items: [] } });
        return true;
      }
      if (url.pathname === "/api/content/units/epub" && method === "GET") {
        await route.fulfill({
          json: readingUnits(
            "forward-reader",
            sources.map((source_id, index) => ({
              source_id,
              title: titles[index],
              sentence_count: 2,
            })),
            toc,
          ),
        });
        return true;
      }
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
      if (await fulfillIdleInteractionRoute(route, url)) return true;
      return fulfillNavBootstrapRoute(route, url);
    },
  );

  await page.goto(`/reading?source_id=${encodeURIComponent(sources[0])}`);
  await expect(
    page.getByRole("heading", { name: titles[0], exact: true }),
  ).toBeVisible();
  await page.clock.runFor(1_600);
  expect(reads[0]).toEqual({
    source: sources[0],
    previous: null,
    revision: null,
  });
  expect(reads.some((read) => read.source === sources[3])).toBe(false);
  expect(
    reads.every((read) => read.previous === null && read.revision === null),
  ).toBe(true);
  const navigate = async (index: number) => {
    forwardDemand =
      index === activeIndex + 1
        ? { source: sources[index], previous: sources[activeIndex] }
        : null;
    await page.getByRole("button", { name: /TOC/i }).click();
    await page
      .getByTestId("reading-toc-panel")
      .getByRole("button", { name: new RegExp(`^${titles[index]}`) })
      .click();
    await expect(
      page.getByRole("heading", { name: titles[index], exact: true }),
    ).toBeVisible();
    activeIndex = index;
    forwardDemand = null;
    await page.clock.runFor(1_600);
  };
  await navigate(1);
  await navigate(2);
  await navigate(0);
  await navigate(2);
  // A retained hit must not manufacture another HTTP demand. Acquisitions are
  // bounded by the four actual directory positions and two representations.
  expect(reads.length).toBeLessThanOrEqual(sources.length * 2);
  const retained = await readRetainedContent(page, "reading-core");
  expect(retained.some((row) => row.value.id === sources[0])).toBe(true);
  expect(retained.some((row) => row.value.id === sources[2])).toBe(true);
  for (const row of retained) {
    expect(sources).toContain(row.value.id);
    expect(row.value.core_revision).toBe(revision);
    expect(row.value.metadata.document_revision).toBe(revision);
    expect(row.retention.kind).toBe("revision");
  }
});
