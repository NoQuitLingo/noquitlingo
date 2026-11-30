import {
  expect,
  test,
  type Frame,
  type Request as PlaywrightRequest,
} from "@playwright/test";
import {
  retainedReadingHeaders,
  readRetainedContent,
  readCommittedLocalData,
} from "./helpers/retainedContent";
import { createStudyPreparation } from "./helpers/studyPreparation";
import {
  e2eAccessToken,
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
  readJsonBody,
} from "./helpers/apiMock";
import {
  digestFixture,
  fulfillActivityReceipt,
  readCanonicalBookmark,
  readingUnits,
} from "./helpers/interactionLocalData";

test("Sentence Study shows persisted sentences before live counters, retries safely and retires denied content", async ({
  page,
}) => {
  await page.clock.install();
  const pageErrors: Error[] = [];
  page.on("pageerror", (error) => pageErrors.push(error));
  await installAuthenticatedSession(page);
  const id = "epub:cached-study@u3:0",
    revision = "a".repeat(64);
  const sentences = [
    "Saved study begins with careful observation.",
    "The correct sentence resumes after live state is checked.",
    "The final sentence must not reset after background validation.",
  ];
  const core = {
    requested_source_id: id,
    id,
    source_type: "epub",
    core_revision: revision,
    title: "Persisted Sentence Study",
    full_text: sentences.join(" "),
    sentence_count: 3,
    sentences: sentences.map((text, index) => ({ text, index })),
    blocks: [{ type: "paragraph", text: sentences.join(" "), sentences }],
    metadata: {
      artifact_key: revision,
      document_revision: revision,
      filename: "cached-study.epub",
      source_item_id: "cached-study",
      toc: [],
      content_profile: "prose",
      progress_unit: "sentence",
      capabilities: { supports_sentence_study: true },
    },
  };
  const studyPreparation = createStudyPreparation(
    id,
    revision,
    sentences.length,
    1,
  );
  await page.addInitScript(() =>
    localStorage.setItem("token_expiry", String(Date.now() + 90 * 86_400_000)),
  );
  let phase = "initial-failed",
    remoteIndex = 1,
    progressVersion = "b".repeat(64),
    completed = false;
  let release!: () => void,
    releaseCatalog!: () => void,
    releaseExpiry!: () => void;
  const exitDeliveries: Array<{
    request: PlaywrightRequest;
    release: () => void;
    finish: () => void;
    finished: Promise<void>;
  }> = [];
  const canceledRequests = new Set<PlaywrightRequest>();
  page.on("requestfailed", (request) => canceledRequests.add(request));
  const releaseExitWrite = () =>
    exitDeliveries.forEach((delivery) => delivery.release());
  const expiryBarrier = new Promise<void>((done) => {
    releaseExpiry = done;
  });
  const held = new Promise<void>((done) => {
    release = done;
  });
  const catalog = new Promise<void>((done) => {
    releaseCatalog = done;
  });
  const writes: Array<{ phase: string; index: number }> = [];
  const reads: Array<{ phase: string; lane: string }> = [];
  const records: Array<Record<string, unknown>> = [];
  const replays: Array<{
    source_id: string;
    anchor: { kind: string; index: number };
    progress_version: string;
    document_revision: string;
    is_completed: boolean;
  }> = [];
  const progress = () => ({
    source_type: "epub",
    source_id: id,
    document_revision: revision,
    anchor: { kind: "sentence", index: remoteIndex },
    updated_at: null,
    is_completed: completed,
    progress_version: progressVersion,
  });
  await installStrictApiMock(
    page,
    "Sentence Study cache",
    async (route, url) => {
      const method = route.request().method();
      if (url.pathname === "/api/content/reading/core" && method === "GET") {
        const includeSentences =
          url.searchParams.get("include_sentences") === "true";
        reads.push({ phase, lane: includeSentences ? "core" : "reading-core" });
        expect(url.searchParams.get("source_id")).toBe(id);
        if (phase === "expiring") await expiryBarrier;
        await route.fulfill({
          json: includeSentences ? core : { ...core, sentences: undefined },
          headers: retainedReadingHeaders(id, revision, includeSentences),
        });
        return true;
      }
      if (
        url.pathname ===
          `/api/learning/local/prepare/study/${encodeURIComponent(id)}` &&
        method === "GET"
      ) {
        reads.push({ phase, lane: "learning" });
        if (phase === "held") await held;
        const failed = ["initial-failed", "failed"].includes(phase);
        await route.fulfill({
          status: failed ? 503 : 200,
          headers: { "cache-control": "no-store" },
          json: failed
            ? { detail: "private study diagnostic" }
            : studyPreparation.snapshot(),
        });
        return true;
      }
      if (url.pathname === "/api/content/catalog/epub" && method === "GET") {
        await catalog;
        await route.fulfill({ json: { items: [] } });
        return true;
      }
      if (url.pathname === "/api/content/units/epub" && method === "GET") {
        expect(url.searchParams.get("item_id")).toBe("cached-study");
        if (phase === "exit-held") {
          await route.fulfill({
            status: 503,
            json: { detail: "private directory diagnostic" },
          });
          return true;
        }
        await route.fulfill({
          json: readingUnits("cached-study", [
            { source_id: id, title: core.title, sentence_count: 3 },
          ]),
        });
        return true;
      }
      if (
        url.pathname === "/api/content/progress/resolve" &&
        method === "GET"
      ) {
        reads.push({ phase, lane: "progress" });
        expect(url.searchParams.get("source_id")).toBe(id);
        expect(url.searchParams.get("anchor_kind")).toBe("sentence");
        const index = Number(url.searchParams.get("anchor_index"));
        expect(index).toBeGreaterThanOrEqual(0);
        expect(index).toBeLessThan(3);
        if (phase === "denied") {
          await route.fulfill({
            status: 403,
            json: { detail: "content_restricted" },
          });
        } else {
          await route.fulfill({
            json: {
              requested_source_id: id,
              source_type: "epub",
              source_id: id,
              document_revision: revision,
              anchor: { kind: "sentence", index },
              total: 3,
              content_version: revision,
              progress_version: progressVersion,
              progress: progress(),
            },
          });
        }
        return true;
      }
      if (
        url.pathname === "/api/content/progress/replay" &&
        method === "POST"
      ) {
        const body = await readJsonBody<
          (typeof replays)[number] & {
            content_version: string;
            source_type: string;
          }
        >(route);
        expect(body).toMatchObject({
          source_type: "epub",
          source_id: id,
          document_revision: revision,
          content_version: revision,
          anchor: { kind: "sentence" },
        });
        expect(body).not.toHaveProperty("write_id");
        expect(body.progress_version).toMatch(/^[a-f0-9]{64}$/);
        expect(body.anchor.index).toBeGreaterThanOrEqual(0);
        expect(body.anchor.index).toBeLessThan(3);
        replays.push(body);
        writes.push({ phase, index: body.anchor.index });
        let exitDelivery: (typeof exitDeliveries)[number] | undefined;
        if (phase === "exit-held") {
          let release!: () => void, finish!: () => void;
          const barrier = new Promise<void>((done) => {
            release = done;
          });
          const finished = new Promise<void>((done) => {
            finish = done;
          });
          exitDelivery = {
            request: route.request(),
            release,
            finish,
            finished,
          };
          exitDeliveries.push(exitDelivery);
          await barrier;
        }
        if (
          body.progress_version !== progressVersion &&
          (body.anchor.index !== remoteIndex ||
            (body.is_completed && !completed))
        ) {
          await route.fulfill({
            status: 409,
            json: { detail: "progress_changed" },
          });
        } else {
          // Frozen lost-ACK CAS is confirmed only if its effect is already true.
          if (body.progress_version === progressVersion) {
            remoteIndex = body.anchor.index;
            completed ||= body.is_completed;
            progressVersion = digestFixture([progressVersion, body]);
          }
          await route.fulfill({ json: progress() });
        }
        exitDelivery?.finish();
        return true;
      }
      if (url.pathname === "/api/content/progress" && method === "GET") {
        expect(url.searchParams.get("source_id")).toBe(id);
        await route.fulfill({ json: progress() });
        return true;
      }
      // Retired mutable reading/state and ordinary progress PUT must not masquerade
      // as prepared eligibility or a canonical conditional bookmark receipt.
      if (
        url.pathname === "/api/learning/local/evidence" &&
        method === "POST"
      ) {
        records.push(await studyPreparation.fulfillReceipt(route));
        return true;
      }
      if (
        url.pathname === "/api/sentence-study/detect-collocations" &&
        method === "POST"
      ) {
        await route.fulfill({ json: { collocations: [] } });
        return true;
      }
      if (
        url.pathname === "/api/sentence-study/prefetch-collocations" &&
        method === "POST"
      ) {
        await route.fulfill({ json: { status: "ok" } });
        return true;
      }
      if (url.pathname === "/api/content/activity" && method === "POST") {
        await fulfillActivityReceipt(route);
        return true;
      }
      if (url.pathname === "/api/auth/refresh" && method === "POST") {
        await route.fulfill({
          json: {
            access_token: e2eAccessToken,
            refresh_token: "e2e-refresh",
            token_type: "bearer",
            expires_in: 3600,
          },
        });
        return true;
      }
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
      return fulfillNavBootstrapRoute(route, url);
    },
  );
  const studyRows = async () =>
    (await readRetainedContent(page, "reading-core")).filter((row) =>
      Array.isArray(row.value.sentences),
    );
  try {
    await page.goto(`/sentence-study?source_id=${encodeURIComponent(id)}`);
    await expect(
      page.getByRole("button", { name: "Try again", exact: true }),
    ).toBeVisible();
    const failedReads = reads.filter(
      (read) => read.phase === "initial-failed" && read.lane === "learning",
    ).length;
    expect(failedReads).toBeGreaterThan(0);
    await page.clock.runFor(1_200);
    expect(
      reads.filter(
        (read) => read.phase === "initial-failed" && read.lane === "learning",
      ),
    ).toHaveLength(failedReads);
    phase = "cold";
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    // Explicit retry must acquire the failed prepared subject, even during its
    // ordinary refresh cooldown. Never advance the clock to hide a broken retry.
    await expect(page.getByText("2 / 3")).toBeVisible();
    await expect(page.getByText(sentences[1], { exact: true })).toBeVisible();
    await page.clock.runFor(1_200);
    expect(writes.some((write) => write.index === 0)).toBe(false);
    await expect.poll(async () => (await studyRows()).length).toBe(1);
    await expect
      .poll(
        async () =>
          (await readCommittedLocalData(page)).records.filter(
            (row) =>
              row.collection === "review-items" && row.parent === "study",
          ).length,
      )
      .toBe(1);
    await expect
      .poll(() => readCanonicalBookmark(page, id, revision))
      .toMatchObject({
        identity: { sourceId: id, documentRevision: revision, total: 3 },
        anchor: { kind: "sentence", index: 1 },
        pending: false,
      });
    phase = "held";
    await page.reload({ waitUntil: "domcontentloaded" });
    const opening = page.getByRole("status", {
        name: "Opening reading chapter",
      }),
      preview = page.getByTestId("reading-cached-preview");
    await expect(opening).toHaveCount(0);
    await expect(preview).toHaveCount(0);
    await expect(page.getByText(sentences[1], { exact: true })).toBeVisible();
    // The former pair of reading/state reads is now factual canonical bookmark
    // resolution. Stored prepared learning details stay visible independently.
    await expect
      .poll(
        () =>
          reads.filter(
            (read) => read.phase === "held" && read.lane === "learning",
          ).length,
      )
      .toBe(1);
    expect(
      reads
        .filter((read) => read.phase === "held")
        .some((read) => read.lane === "state"),
    ).toBe(false);
    // Retired legacy exit/entry viewport saves used to create a replay here.
    // A canonical owner with no navigation must preserve its factual bookmark
    // without manufacturing a command or a conditional progress write.
    expect(replays).toHaveLength(0);
    expect(await readCanonicalBookmark(page, id, revision)).toMatchObject({
      identity: { sourceId: id, documentRevision: revision, total: 3 },
      anchor: { kind: "sentence", index: 1 },
      pending: false,
      basis: { content_version: revision, progress_version: progressVersion },
    });
    const writesAtPreview = writes.length;
    await page.clock.runFor(1_200);
    expect(writes).toHaveLength(writesAtPreview);
    await expect(
      page.getByRole("button", { name: "Got it", exact: true }),
    ).toBeEnabled();
    phase = "failed";
    release();
    await expect(page.getByText("2 / 3")).toBeVisible();
    await expect(page.getByText("private study diagnostic")).toHaveCount(0);
    expect(writes).toHaveLength(writesAtPreview);
    phase = "ready";
    await page.getByRole("button", { name: "Got it", exact: true }).click();
    await expect(page.getByText("3 / 3")).toBeVisible();
    await expect
      .poll(() => readCanonicalBookmark(page, id, revision))
      .toMatchObject({ anchor: { kind: "sentence", index: 2 } });
    await expect
      .poll(
        async () =>
          (await readCommittedLocalData(page)).records.find(
            (row) =>
              row.collection === "review-items" && row.parent === "study",
          )?.value.data.progress.current_index,
      )
      .toBe(2);
    await expect.poll(() => records.length).toBe(1);
    await expect(page.getByText("3 / 3")).toBeVisible();
    expect(records[0].sentence_index).toBe(1);
    await page.clock.runFor(1_200);
    expect(writes.some((write) => write.index === 0)).toBe(false);
    phase = "failed";
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await expect(
      page.getByText(
        "We couldn't update your study details. You can keep studying. Try again.",
      ),
    ).toHaveCount(0);
    await expect
      .poll(() => reads.some((read) => read.phase === "failed"))
      .toBe(true);
    await expect(page.getByText("3 / 3")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Got it", exact: true }),
    ).toBeEnabled();
    phase = "ready";
    const preparedAt = async () =>
      (await readCommittedLocalData(page)).records.find(
        (row) => row.collection === "review-items" && row.parent === "study",
      )!.value.preparedAt as number;
    const beforeRefresh = await preparedAt();
    const refreshedLearning = page.waitForResponse(
      (response) =>
        response
          .url()
          .includes(
            `/api/learning/local/prepare/study/${encodeURIComponent(id)}`,
          ) && response.status() === 200,
    );
    await page.clock.fastForward(31_000);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await refreshedLearning;
    // Response arrival is not admission: settle the actual prepared commit
    // before changing phases/aging the document, so old work is not relabeled.
    await expect.poll(preparedAt).toBeGreaterThan(beforeRefresh);
    await expect(
      page.getByText(
        "We couldn't update your study details. You can keep studying. Try again.",
      ),
    ).toHaveCount(0);
    await expect(page.getByText("3 / 3")).toBeVisible();
    // Learning publication and the separately owned content-cache write are
    // independent. Observe the exact restored content row before aging it.
    let retained: Awaited<ReturnType<typeof studyRows>>[number] | undefined;
    await expect
      .poll(async () => {
        retained = (await studyRows())[0];
        return retained?.value.core_revision;
      })
      .toBe(revision);
    if (!retained) throw new Error("No committed Study content row");
    await page.clock.setFixedTime(
      retained.validatedAt + 7 * 86_400_000 + 1_000,
    );
    // The previous document can still finish its ordinary foreground acquisition.
    // Attribute the expired-entry bound to the actual new main document, not the
    // time at which the driver starts aging/reloading the old document.
    const markExpiredEntry = (frame: Frame) => {
      if (frame !== page.mainFrame()) return;
      phase = "expiring";
      page.off("framenavigated", markExpiredEntry);
    };
    page.on("framenavigated", markExpiredEntry);
    try {
      await page.reload({ waitUntil: "domcontentloaded" });
    } finally {
      page.off("framenavigated", markExpiredEntry);
    }
    await expect(opening).toHaveCount(0);
    await expect(preview).toHaveCount(0);
    await expect(page.getByText("3 / 3")).toBeVisible();
    await expect
      .poll(
        () =>
          reads.filter(
            (read) => read.phase === "expiring" && read.lane === "core",
          ).length,
      )
      .toBe(1);
    await expect
      .poll(
        () =>
          reads.filter(
            (read) => read.phase === "expiring" && read.lane === "learning",
          ).length,
      )
      .toBe(1);
    expect(
      reads
        .filter((read) => read.phase === "expiring")
        .some((read) => read.lane === "state"),
    ).toBe(false);
    await page.clock.fastForward(11_000);
    await expect(opening).toHaveCount(0);
    await expect(preview).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Got it", exact: true }),
    ).toBeEnabled();
    await expect(page.getByText(sentences[0], { exact: true })).toHaveCount(0);
    phase = "ready";
    releaseExpiry();
    await expect(page.getByText("3 / 3")).toBeVisible();
    phase = "exit-held";
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(page.getByText("2 / 3")).toBeVisible();
    await page.clock.runFor(1_200);
    const heldReplays = () =>
      replays.filter((_, index) => writes[index].phase === "exit-held");
    // Canonical owner and bounded background delivery may share the same frozen
    // CAS over HTTP. Retire the old exactly-one transport assumption, not the
    // exactly-one factual navigation: every delivery must be byte-equivalent.
    await expect.poll(() => heldReplays().length).toBeGreaterThan(0);
    const heldReceipt = structuredClone(heldReplays()[0]);
    expect(heldReceipt.anchor).toEqual({ kind: "sentence", index: 1 });
    expect(heldReplays()).toEqual(heldReplays().map(() => heldReceipt));
    const deliveriesWhileHeld = heldReplays().length;
    await page.clock.runFor(1_200);
    expect(heldReplays()).toHaveLength(deliveriesWhileHeld);
    expect(heldReplays()).toEqual(heldReplays().map(() => heldReceipt));
    await page.getByRole("button", { name: "Exit", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Got it", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Try again", exact: true }),
    ).toBeVisible();
    await expect(page.getByText("No articles available")).toHaveCount(0);
    await expect(page.getByText("private directory diagnostic")).toHaveCount(0);
    expect(pageErrors).toEqual([]);
    // The durable conditional receipt is now the scoped canonical bookmark,
    // not a legacy content-progress-pending slot. Inspect its exact frozen bytes.
    const readPending = () =>
      page.evaluate(
        async ({ id, revision }) => {
          const path = "/src/utils/webReadingProgressStorage.ts";
          const authPath = "/src/api/auth.ts";
          const storage = (
            await import(/* @vite-ignore */ path)
          ).getWebReadingProgressStorage();
          const scope = (
            await import(/* @vite-ignore */ authPath)
          ).getAuthSessionScope();
          if (!scope) throw new Error("No admitted pending bookmark account");
          const [origin, account] = JSON.parse(scope);
          const prefix = `lumoralingo:reading-bookmark:v1:${encodeURIComponent(account)}:${encodeURIComponent(origin)}:`;
          const keys = (await storage.readReadingProgressKeys()).filter(
            (key: string) =>
              key.startsWith(prefix) &&
              key.endsWith(`:${encodeURIComponent(id)}:${revision}`),
          );
          const rows = await Promise.all(
            keys.map(async (key: string) => ({
              key,
              raw: await storage.getItem(key),
            })),
          );
          return rows.filter((row) => row.raw && JSON.parse(row.raw).pending);
        },
        { id, revision },
      );
    const pendingAtExit = await readPending();
    expect(pendingAtExit).toHaveLength(1);
    expect(JSON.parse(pendingAtExit[0].raw)).toMatchObject({
      version: 1,
      identity: { sourceId: id, documentRevision: revision, total: 3 },
      anchor: { kind: "sentence", index: 1 },
      pending: true,
      basis: {
        content_version: revision,
        progress_version: replays[replays.length - 1].progress_version,
      },
    });
    // Exit retires the workspace transport, not the account's admitted durable
    // background owner. Isolate the canceled old caller's late response first;
    // other legitimate ACKs stay held while its byte-preservation is checked.
    await expect
      .poll(
        () =>
          exitDeliveries.filter((delivery) =>
            canceledRequests.has(delivery.request),
          ).length,
      )
      .toBe(1);
    const retiredDelivery = exitDeliveries.find((delivery) =>
      canceledRequests.has(delivery.request),
    )!;
    phase = "ready";
    retiredDelivery.release();
    await retiredDelivery.finished;
    expect(await readPending()).toEqual(pendingAtExit);
    releaseExitWrite();
    await Promise.all(exitDeliveries.map((delivery) => delivery.finished));
    // The catalog is still held: retry the selected book directly, including
    // a synthetic selection created by direct Study entry.
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: core.title, exact: true }),
    ).toBeVisible();
    expect(pageErrors).toEqual([]);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByText("2 / 3")).toBeVisible();
    // Old-document learning work may still start while reload tears it down.
    // Attribute the denial access boundary to the actual committed new document.
    const markDeniedEntry = (frame: Frame) => {
      if (frame !== page.mainFrame()) return;
      phase = "denied";
      page.off("framenavigated", markDeniedEntry);
    };
    page.on("framenavigated", markDeniedEntry);
    try {
      await page.reload({ waitUntil: "domcontentloaded" });
    } finally {
      page.off("framenavigated", markDeniedEntry);
    }
    // Canonical progress resolution is the actual opening access boundary. A
    // denial there withdraws approved retained text and prevents automatic loops.
    await expect
      .poll(() => reads.filter((read) => read.phase === "denied"))
      .toEqual([{ phase: "denied", lane: "progress" }]);
    await expect(preview).toHaveCount(0);
    await expect(page.getByText(sentences[0], { exact: true })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Got it", exact: true }),
    ).toHaveCount(0);
    await page.clock.fastForward(120_000);
    expect(reads.filter((read) => read.phase === "denied")).toHaveLength(1);
  } finally {
    release();
    releaseCatalog();
    releaseExpiry();
    releaseExitWrite();
  }
});
