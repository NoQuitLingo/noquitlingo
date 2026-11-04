import { afterEach, describe, expect, it, vi } from "vitest";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { apiGet, type LearningSnapshot } from "@lumoralingo/api";
import { ClientReadCache } from "../../clientCache/clientReadCache";
import { createCacheScope } from "../../clientCache/identity";
import { chapterContentKey } from "../../clientCache/localRetention";
import { createMemoryCacheStorage } from "../../clientCache/memoryStorage";
import type { LocalRecord, PreparationRecipe } from "../contracts";
import { createIndexedDbLocalDataStorage } from "../indexedDbStorage";
import { projectedRecord } from "../records";
import { LocalDataRuntime } from "../runtime";
import { createLocalSqliteFixture } from "../testing/sqliteFixture";
import type { LocalImageOwner } from "./images";
import { learningSubjectResource, registerLearning } from "./learning";
import {
  readingPreparationCandidates,
  registerReadingPreparation,
} from "./reading";
import { readingMaterialCheckpoint } from "./readingMaterial";

vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
  apiGet: vi.fn(),
}));
const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((fn) => fn());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.mocked(apiGet).mockReset();
});
const scope = createCacheScope("https://reading-preparation.test", "a"),
  revision = "a".repeat(64);
const basis = `sha256:${"b".repeat(64)}`;
const entry = (sourceId: string, order = "0000") =>
  projectedRecord(
    "open-targets",
    `reading:entry:${sourceId}`,
    { sourceId },
    { parent: "reading:entries", revision, order },
  );
const prepared = (sourceId: string, order = "0000") =>
  projectedRecord(
    "open-targets",
    `reading:prepared:${sourceId}`,
    { sourceId },
    { parent: "reading:prepared", revision, order },
  );
const active = (sourceId: string) =>
  projectedRecord(
    "open-targets",
    "reading:active",
    { sourceId, documentRevision: revision },
    { revision },
  );
function directory(
  item: string,
  units: Array<[number, string]>,
  total = 100,
): LocalRecord[] {
  const parent = JSON.stringify([item, revision]);
  return [
    projectedRecord(
      "open-targets",
      `reading:book:${item}`,
      {
        item_id: item,
        title: item,
        document_revision: revision,
        total_units: total,
        toc: [],
        parent,
      },
      { parent: item, revision, order: `zzzz:${item}` },
    ),
    ...units.map(([offset, sourceId]) =>
      projectedRecord(
        "library-units",
        `${parent}:${sourceId}`,
        { source_id: sourceId, title: sourceId },
        { parent, revision, order: String(offset).padStart(12, "0") },
      ),
    ),
  ];
}
const imageUri = (index: number) =>
  `/api/content/delivery/image/42/images/${String(index + 1).padStart(64, "0")}?revision=${revision}`;
const snapshot = (
  domain: "reading" | "study",
  target: string,
  sourceId: string,
): LearningSnapshot => ({
  protocol_version: 1,
  domain,
  target,
  content_revision: revision,
  basis,
  data: {
    eligible: true,
    item: { id: 7, unit_source_id: sourceId },
    sentence_total: 1,
    signals: [],
    highlight_sentence_indexes: [],
    session_id: null,
  },
});

for (const adapter of ["sqlite", "indexeddb"] as const)
  describe(`Reading preparation on ${adapter}`, () => {
    async function fixture() {
      vi.stubGlobal("BroadcastChannel", undefined);
      vi.stubGlobal("IDBKeyRange", IDBKeyRange);
      vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
      const sql =
        adapter === "sqlite" ? await createLocalSqliteFixture() : undefined;
      if (sql) cleanup.push(sql.close);
      const storage =
        sql?.storage ??
        (await createIndexedDbLocalDataStorage(new IDBFactory()));
      const contentStorage = createMemoryCacheStorage();
      const failedSources = new Set<string>(),
        imageCounts = new Map<string, number>();
      const request = vi.fn(async (path: string) => {
        const params = new URL(path, "https://reading-preparation.test")
          .searchParams;
        const sourceId = params.get("source_id");
        if (!sourceId || !path.startsWith("/api/content/reading/core?"))
          throw new Error(`Unexpected request: ${path}`);
        if (failedSources.has(sourceId)) throw new Error("unavailable-chapter");
        const includeSentences = params.get("include_sentences") === "true",
          images = imageCounts.get(sourceId) ?? 0;
        return Response.json(
          {
            requested_source_id: sourceId,
            id: sourceId,
            source_type: "epub",
            core_revision: revision,
            title: sourceId,
            full_text: "One.",
            sentence_count: 1,
            sentences: [{ index: 0, text: "One." }],
            blocks: [
              { type: "paragraph", text: "One." },
              ...Array.from({ length: images }, (_, index) => ({
                type: "image",
                image_path: `Images/${index}.jpg`,
              })),
            ],
            metadata: {
              artifact_key: revision,
              image_delivery_urls: Object.fromEntries(
                Array.from({ length: images }, (_, index) => [
                  `Images/${index}.jpg`,
                  imageUri(index),
                ]),
              ),
            },
          },
          {
            headers: {
              "X-Lumora-Local-Retention": "v1",
              "X-Lumora-Content-Key": chapterContentKey(
                sourceId,
                includeSentences,
              ),
              "X-Lumora-Content-Revision": revision,
              ETag: `"${revision}"`,
              "Cache-Control": "private, max-age=0",
            },
          },
        );
      });
      // A controlled image-owner boundary; these acknowledgments do not qualify files.
      const prepareImage = vi
        .fn<LocalImageOwner["prepare"]>()
        .mockResolvedValue(true);
      let runtime: LocalDataRuntime | undefined,
        cache: ClientReadCache | undefined,
        unregister: (() => void) | undefined;
      async function start(kind: "reading" | "learning" = "reading") {
        unregister?.();
        runtime?.dispose();
        cache?.dispose();
        const next = new LocalDataRuntime(async () => storage);
        runtime = next;
        vi.spyOn(next, "wake").mockImplementation(() => undefined);
        next.setAvailable(false);
        next.setScope(scope);
        const context = await next.context();
        const nextCache = new ClientReadCache(contentStorage);
        nextCache.setScope(scope);
        cache = nextCache;
        const recipes: PreparationRecipe[] = [];
        vi.spyOn(next, "registerRecipe").mockImplementation((recipe) => {
          recipes.push(recipe);
          return () => undefined;
        });
        const owner = {
          cache: nextCache,
          request,
          images: { prepare: prepareImage },
        };
        const remove =
          kind === "reading"
            ? registerReadingPreparation(
                next,
                request,
                nextCache,
                undefined,
                owner.images,
              )
            : registerLearning(next, owner);
        unregister = remove;
        cleanup.push(
          () => next.dispose(),
          () => nextCache.dispose(),
          remove,
        );
        return {
          runtime: next,
          context,
          recipes,
          owner,
          recipe: recipes.find(
            (recipe) =>
              recipe.id ===
              (kind === "reading"
                ? "reading:neighbors"
                : "learning:reading-material"),
          )!,
        };
      }
      async function seed(
        context: Awaited<ReturnType<LocalDataRuntime["context"]>>,
        records: LocalRecord[],
      ) {
        for (let index = 0; index < records.length; index += 100) {
          await context.commit({
            origin: "remote",
            upserts: records.slice(index, index + 100),
          });
        }
      }
      return {
        storage,
        request,
        coreRequests: () =>
          request.mock.calls.map(([path]) => {
            const query = new URL(path, "https://reading-preparation.test")
              .searchParams;
            return {
              sourceId: query.get("source_id")!,
              sentences: query.get("include_sentences") === "true",
            };
          }),
        failedSources,
        imageCounts,
        prepareImage,
        start,
        seed,
      };
    }

    it("restarts a directory sweep after its persisted terminal cursor", async () => {
      const f = await fixture();
      const first = await f.start();
      const directoryRecipe = first.recipes.find(
        (recipe) => recipe.id === "reading:directories",
      )!;
      await directoryRecipe.run(first.context);
      expect(
        (await first.context.checkpoint("reading:prepare-directories"))?.cursor,
      ).toEqual({ after: null });

      const resumed = await f.start();
      const resumedRecipe = resumed.recipes.find(
        (recipe) => recipe.id === "reading:directories",
      )!;
      await expect(resumedRecipe.run(resumed.context)).resolves.toBe(false);
      expect(f.request).not.toHaveBeenCalled();
    });

    it("skips PDF reading targets and resumes prose directories across restart", async () => {
      const f = await fixture();
      let run = await f.start();
      const books = [
        { id: "document", format: " PDF ", sourceId: "pdf:document:0" },
        { id: "novel", format: "epub", sourceId: "epub:novel:0" },
        { id: "converted", format: "mobi", sourceId: "epub:converted:0" },
        { id: "notes", format: "plain_text", sourceId: "plain_text:notes:0" },
      ];
      await f.seed(
        run.context,
        books.map((book, index) =>
          projectedRecord(
            "library-items",
            book.id,
            {
              source_format: book.format,
              open_targets: {
                reading: { path: "/reading", query: { book_id: book.id } },
              },
            },
            { order: String(index).padStart(4, "0") },
          ),
        ),
      );
      f.request.mockImplementation(async (path) => {
        const query = new URL(path, "https://reading-preparation.test")
          .searchParams;
        const book = books.find((book) => book.id === query.get("item_id"));
        if (!book || !path.startsWith("/api/content/units/epub?"))
          throw new Error(`Unexpected directory request: ${path}`);
        return Response.json({
          item_id: book.id,
          document_revision: revision,
          total_units: 1,
          offset: 0,
          has_more: false,
          units: [{ source_id: book.sourceId, title: book.id }],
        });
      });
      const recipe = () =>
        run.recipes.find((recipe) => recipe.id === "reading:directories")!;
      await expect(recipe().run(run.context)).resolves.toBe(true);
      expect(f.request).not.toHaveBeenCalled();

      // The skip must commit its scan position so reopening reaches later books.
      run = await f.start();
      for (let index = 0; index < 3; index++)
        await expect(recipe().run(run.context)).resolves.toBe(index < 2);
      expect(
        f.request.mock.calls.map(([path]) =>
          new URL(path, "https://reading-preparation.test").searchParams.get(
            "item_id",
          ),
        ),
      ).toEqual(["novel", "converted", "notes"]);
      const units = await run.context.query({
        collection: "library-units",
        limit: 10,
      });
      expect(
        units.records
          .map((row) => (row.value as { source_id: string }).source_id)
          .sort(),
      ).toEqual(["epub:converted:0", "epub:novel:0", "plain_text:notes:0"]);
    });

    it("keeps unavailable directories partial, advances across restart and resumes their original offset after cooldown", async () => {
      const f = await fixture();
      let run = await f.start();
      await f.seed(
        run.context,
        ["bad", "good"].map((id) =>
          projectedRecord("library-items", id, {
            source_format: "epub",
            open_targets: { reading: { query: { book_id: id } } },
          }),
        ),
      );
      await run.context.commit({
        origin: "remote",
        checkpoint: {
          id: "reading:units:bad",
          recipe: 1,
          snapshot: revision,
          cursor: { offset: 50, total: 100 },
          coverage: "partial",
          synchronizedAt: Date.now(),
        },
      });
      let recovered = false;
      f.request.mockImplementation(async (path) => {
        const query = new URL(path, "https://reading-preparation.test")
          .searchParams;
        const book = query.get("item_id");
        if (book === "bad" && !recovered)
          return new Response(null, { status: 404 });
        return Response.json({
          item_id: book,
          document_revision: revision,
          total_units: book === "bad" ? 100 : 1,
          offset: Number(query.get("offset")),
          has_more: false,
          units: [{ source_id: `epub:${book}:0`, title: "Chapter" }],
        });
      });
      const recipe = () =>
        run.recipes.find((row) => row.id === "reading:directories")!;
      await expect(recipe().run(run.context)).resolves.toBe(true);
      run = await f.start();
      await recipe().run(run.context);
      await recipe().run(run.context);
      expect(
        f.request.mock.calls.map(([path]) =>
          new URL(path, "https://reading-preparation.test").searchParams.get(
            "item_id",
          ),
        ),
      ).toEqual(["bad", "good"]);
      expect(await run.context.checkpoint("reading:units:bad")).toMatchObject({
        coverage: "partial",
        cursor: { offset: 50 },
      });
      expect(await run.context.checkpoint("reading:units:good")).toMatchObject({
        coverage: "complete",
      });

      recovered = true;
      vi.mocked(Date.now).mockReturnValue(1_800_000_000_000 + 30 * 60_000 + 1);
      await recipe().run(run.context);
      await recipe().run(run.context);
      const last = f.request.mock.calls.at(-1)![0];
      expect(
        new URL(last, "https://reading-preparation.test").searchParams.get(
          "offset",
        ),
      ).toBe("50");
      expect(await run.context.checkpoint("reading:units:bad")).toMatchObject({
        coverage: "complete",
      });
    });

    it("prepares active and recent books, directoryless entries and exact sparse neighbors beyond the first directory page", async () => {
      const f = await fixture(),
        run = await f.start();
      const a = (index: number) => `epub:active-book:${index}`;
      const b = (index: number) => `epub:recent-book:${index}`;
      const standalone = "epub:saved-without-directory:5";
      const sparse = "epub:sparse:88",
        sparsePrevious = "epub:sparse:12",
        sparseNextTwo = "epub:sparse:3",
        distant = "epub:sparse:89";
      const preparedOnly = "epub:prepared-only:0";
      const rows = [
        ...Array.from({ length: 225 }, (_, index) =>
          projectedRecord(
            "open-targets",
            `unrelated:${index}`,
            { id: index },
            { order: `000:${String(index).padStart(4, "0")}` },
          ),
        ),
        active(a(2)),
        entry(b(1), "1000"),
        entry(standalone, "1001"),
        entry(sparse, "1002"),
        prepared(preparedOnly),
        ...directory(
          "active-book",
          Array.from(
            { length: 7 },
            (_, index) => [index, a(index)] as [number, string],
          ),
        ),
        ...directory(
          "recent-book",
          Array.from(
            { length: 5 },
            (_, index) => [index, b(index)] as [number, string],
          ),
        ),
        ...directory("sparse-book", [
          [9, sparsePrevious],
          [10, sparse],
          [12, sparseNextTwo],
          [80, distant],
        ]),
        ...directory("prepared-only-book", [
          [0, preparedOnly],
          [1, "epub:prepared-only:1"],
        ]),
      ];
      await f.seed(run.context, rows);
      const expected = [
        a(2),
        a(3),
        a(4),
        a(1),
        b(1),
        b(2),
        b(3),
        b(0),
        standalone,
        sparse,
        sparseNextTwo,
        sparsePrevious,
      ];
      expect(await readingPreparationCandidates(run.context)).toEqual(
        expected.map((sourceId) => ({ sourceId, revision })),
      );
      const query = vi.spyOn(run.context, "query");
      for (let turn = 0; turn < expected.length * 2; turn++) {
        const before = f.request.mock.calls.length;
        expect(await run.recipe.run(run.context)).toBe(true);
        // Exactly one chapter variant per turn, including the final candidate.
        expect(f.request.mock.calls.length - before).toBe(1);
      }
      expect(f.coreRequests()).toEqual(
        expected.flatMap((sourceId) => [
          { sourceId, sentences: false },
          { sourceId, sentences: true },
        ]),
      );
      const before = f.request.mock.calls.length;
      expect(await run.recipe.run(run.context)).toBe(false);
      expect(f.request).toHaveBeenCalledTimes(before);
      // IndexedDB must not revisit 225 unrelated historical rows per chapter.
      // One discovery at sweep start and one at wrap still observes the catalog.
      expect(
        query.mock.calls.filter(
          ([q]) =>
            q.collection === "open-targets" &&
            q.parent === undefined &&
            q.ids === undefined,
        ),
      ).toHaveLength(4);
      expect(
        f
          .coreRequests()
          .some((request) =>
            [
              a(5),
              a(6),
              b(4),
              distant,
              preparedOnly,
              "epub:prepared-only:1",
            ].includes(request.sourceId),
          ),
      ).toBe(false);
      // Preparation writes do not recursively expand the root neighborhood.
      expect(await readingPreparationCandidates(run.context)).toEqual(
        expected.map((sourceId) => ({ sourceId, revision })),
      );
    });

    it("retains both representations of the full recent neighborhood across preparation sweeps", async () => {
      const f = await fixture(),
        run = await f.start();
      const source = (book: number, chapter: number) =>
        `epub:neighborhood-${book}:${chapter}`;
      await f.seed(run.context, [
        active(source(20, 1)),
        ...Array.from({ length: 20 }, (_, book) =>
          entry(source(book, 1), String(book).padStart(4, "0")),
        ),
        ...Array.from({ length: 21 }, (_, book) =>
          directory(
            `neighborhood-${book}`,
            Array.from(
              { length: 4 },
              (_, chapter) =>
                [chapter, source(book, chapter)] as [number, string],
            ),
            4,
          ),
        ).flat(),
      ]);
      // One active chapter plus twenty recent roots, each with three neighbors
      // and independent Reading/Study representations, must fit while under bytes.
      for (let turn = 0; turn < 168; turn++)
        expect(await run.recipe.run(run.context)).toBe(true);
      expect(await run.recipe.run(run.context)).toBe(false);
      expect(f.request).toHaveBeenCalledTimes(168);
      expect(
        await run.owner.cache.usage(undefined, ["reading-core"]),
      ).toMatchObject({ entries: 168 });

      vi.mocked(Date.now).mockReturnValue(Date.now() + 300_001);
      for (let turn = 0; turn < 168; turn++)
        expect(await run.recipe.run(run.context)).toBe(true);
      expect(await run.recipe.run(run.context)).toBe(false);
      expect(f.request).toHaveBeenCalledTimes(168);
      // Two full sweeps perform 336 durable preparation turns. Allow headroom
      // for the IndexedDB adapter when the full frontend gate runs concurrently.
    }, 15_000);

    it("invalidates a sweep for newly committed units and a changed active root", async () => {
      const f = await fixture(),
        run = await f.start();
      const first = "epub:changing:0",
        next = "epub:changing:1",
        other = "epub:other:0";
      await f.seed(run.context, [
        active(first),
        ...directory("changing", [[0, first]]),
      ]);
      expect(await run.recipe.run(run.context)).toBe(true);
      expect(f.coreRequests().at(-1)?.sourceId).toBe(first);
      await f.seed(
        run.context,
        directory("changing", [
          [0, first],
          [1, next],
        ]),
      );
      expect(await run.recipe.run(run.context)).toBe(true);
      expect(f.coreRequests().at(-1)).toEqual({
        sourceId: first,
        sentences: true,
      });
      expect(await run.recipe.run(run.context)).toBe(true);
      expect(f.coreRequests().at(-1)?.sourceId).toBe(next);
      await f.seed(run.context, [active(other)]);
      expect(await run.recipe.run(run.context)).toBe(true);
      expect(f.coreRequests().at(-1)?.sourceId).toBe(other);
    });

    it("limits history roots to the latest twenty saved entries", async () => {
      const f = await fixture(),
        run = await f.start();
      const sources = Array.from(
        { length: 21 },
        (_, index) => `epub:history-${index}:0`,
      );
      await f.seed(
        run.context,
        sources.map((sourceId, index) =>
          entry(sourceId, String(index).padStart(4, "0")),
        ),
      );
      expect(await readingPreparationCandidates(run.context)).toEqual(
        sources.slice(0, 20).map((sourceId) => ({ sourceId, revision })),
      );
      for (let turn = 0; turn < 40; turn++) {
        const before = f.request.mock.calls.length;
        expect(await run.recipe.run(run.context)).toBe(true);
        expect(f.request.mock.calls.length - before).toBe(1);
      }
      expect(await run.recipe.run(run.context)).toBe(false);
      expect(
        f.request.mock.calls.some(
          ([path]) =>
            new URL(path, "https://reading-preparation.test").searchParams.get(
              "source_id",
            ) === sources[20],
        ),
      ).toBe(false);
    });

    it.each(["failure", "partial"] as const)(
      "persists rotation after the first chapter is %s and advances other candidates across restart",
      async (state) => {
        const f = await fixture();
        let run = await f.start();
        const first = "epub:first:0",
          second = "epub:second:0";
        await f.seed(run.context, [active(first), entry(second)]);
        if (state === "failure") f.failedSources.add(first);
        else f.imageCounts.set(first, 5);
        expect(await run.recipe.run(run.context)).toBe(true);
        expect(f.coreRequests()).toEqual([
          { sourceId: first, sentences: false },
        ]);
        expect(
          await run.context.checkpoint(readingMaterialCheckpoint(first, false)),
        ).toMatchObject({
          coverage: "partial",
          cursor: { textReady: state === "partial", assetsReady: false },
        });
        const cursor = await run.context.checkpoint("reading:neighbors");
        expect(cursor).toMatchObject({ coverage: "partial", recipe: 2 });

        run = await f.start();
        expect(await run.context.checkpoint("reading:neighbors")).toEqual(
          cursor,
        );
        expect(await run.recipe.run(run.context)).toBe(true);
        expect(f.coreRequests()).toEqual([
          { sourceId: first, sentences: false },
          { sourceId: first, sentences: true },
        ]);
        const afterSecondVariant =
          await run.context.checkpoint("reading:neighbors");
        expect(afterSecondVariant?.cursor).not.toEqual(cursor?.cursor);
        run = await f.start();
        expect(await run.context.checkpoint("reading:neighbors")).toEqual(
          afterSecondVariant,
        );
        expect(await run.recipe.run(run.context)).toBe(true);
        expect(f.coreRequests()).toEqual([
          { sourceId: first, sentences: false },
          { sourceId: first, sentences: true },
          { sourceId: second, sentences: false },
        ]);
        expect(
          await run.context.checkpoint(
            readingMaterialCheckpoint(second, false),
          ),
        ).toMatchObject({ coverage: "complete" });
        if (state === "partial")
          expect(
            f.prepareImage.mock.calls.filter((call) => !call[4]?.localOnly),
          ).toHaveLength(4);
      },
    );

    it("uses the block representation and shared partial-image checkpoint for Reading Review preparation", async () => {
      const f = await fixture(),
        run = await f.start("learning"),
        sourceId = "epub:review-book:0";
      f.imageCounts.set(sourceId, 5);
      vi.mocked(apiGet).mockResolvedValue(snapshot("reading", "7", sourceId));
      await learningSubjectResource("reading", "7").synchronize(run.context);
      await f.seed(run.context, [
        projectedRecord("resource-snapshots", "learning:queue:reading:due", {
          items: [{ id: 7 }],
        }),
      ]);
      expect(await run.recipe.run(run.context)).toBe(true);
      expect(f.coreRequests()).toEqual([{ sourceId, sentences: false }]);
      expect(
        f.prepareImage.mock.calls.filter((call) => !call[4]?.localOnly),
      ).toHaveLength(2);
      expect(
        await run.context.checkpoint(
          readingMaterialCheckpoint(sourceId, false),
        ),
      ).toMatchObject({
        coverage: "partial",
        cursor: { textReady: true, assetsReady: false, images: 2 },
      });
      expect(
        await run.context.checkpoint(readingMaterialCheckpoint(sourceId, true)),
      ).toBeNull();
      expect(
        await run.context.checkpoint("learning:reading-material"),
      ).toMatchObject({ cursor: { after: "7" } });
    });

    it("prepares recent Study neighbors even when their prepared record lies beyond the latest twenty, and restores evidence rotation", async () => {
      const f = await fixture();
      let run = await f.start("learning");
      const root = "epub:study-recent:10",
        next = "epub:study-recent:11",
        nextTwo = "epub:study-recent:12",
        previous = "epub:study-recent:9";
      const supplements = Array.from(
        { length: 25 },
        (_, index) => `epub:other-entry-${index}:0`,
      );
      await f.seed(run.context, [
        entry(root),
        ...directory("study-recent", [
          [9, previous],
          [10, root],
          [11, next],
          [12, nextTwo],
        ]),
        ...supplements.map((sourceId, index) =>
          prepared(sourceId, String(index).padStart(4, "0")),
        ),
        prepared(nextTwo, "9999"),
      ]);
      const latestPrepared = await run.context.query({
        collection: "open-targets",
        parent: "reading:prepared",
        limit: 20,
      });
      expect(latestPrepared.records).toHaveLength(20);
      expect(
        latestPrepared.records.some(
          (record) =>
            (record.value as { sourceId: string }).sourceId === nextTwo,
        ),
      ).toBe(false);
      const requested: string[] = [];
      vi.mocked(apiGet).mockImplementation(async (path) => {
        const prefix = "/api/learning/local/prepare/study/";
        if (!path.startsWith(prefix))
          throw new Error(`Unexpected learning read: ${path}`);
        const sourceId = decodeURIComponent(path.slice(prefix.length));
        requested.push(sourceId);
        if (sourceId === root) throw new Error("study-root-unavailable");
        return snapshot("study", sourceId, sourceId) as never;
      });
      async function turn() {
        run.runtime.setAvailable(true);
        const recipe = run.recipes.find(
          (candidate) => candidate.id === "learning:study-material",
        )!;
        const before = requested.length;
        expect(await recipe.run(run.context)).toBe(true);
        expect(requested.length - before).toBe(1);
        // Study validates each chapter's capability without preparing its images.
        expect(f.coreRequests()).toEqual(
          requested.map((sourceId) => ({ sourceId, sentences: false })),
        );
        expect(f.prepareImage).not.toHaveBeenCalled();
      }
      await turn();
      expect(requested).toEqual([root]);
      const firstCursor = await run.context.checkpoint(
        "learning:study-material",
      );
      expect(firstCursor).toMatchObject({ cursor: { after: root } });
      run = await f.start("learning");
      expect(await run.context.checkpoint("learning:study-material")).toEqual(
        firstCursor,
      );
      await turn();
      await turn();
      await turn();
      expect(requested).toEqual([root, next, nextTwo, previous]);
      expect(
        (await learningSubjectResource("study", nextTwo).read(run.context))
          .data,
      ).toMatchObject({
        snapshot: {
          domain: "study",
          target: nextTwo,
          content_revision: revision,
        },
      });
      // Other entry points supplement the full neighborhood, with a bounded window.
      for (let index = 0; index < 20; index++) await turn();
      expect(requested.slice(4)).toEqual(supplements.slice(0, 20));
      const before = requested.length;
      const recipe = run.recipes.find(
        (candidate) => candidate.id === "learning:study-material",
      )!;
      expect(await recipe.run(run.context)).toBe(false);
      expect(requested).toHaveLength(before);
      expect(requested.filter((sourceId) => sourceId === root)).toHaveLength(1);
      expect(requested).not.toContain(supplements[20]);
    });
  });
