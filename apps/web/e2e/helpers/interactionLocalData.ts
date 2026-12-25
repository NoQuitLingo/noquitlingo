import { createHash } from "node:crypto";
import type {
  components,
  LearningReceipt,
  VocabularyLogWriteResponse,
} from "@noquitlingo/api";
import { expect, type Page, type Route } from "@playwright/test";
import {
  fulfillClientCapabilitiesRoute,
  fulfillJson,
  readJsonBody,
  type ApiRouteHandler,
} from "./apiMock";

export const interactionIdleGetPaths = [
  "/api/client-capabilities",
  "/api/podcast-review/local/prepare/new",
  "/api/podcast-review/local/prepare/due",
  "/api/podcast/playlists",
  "/api/podcast/feeds",
  "/api/podcast/recently-played",
  "/api/podcast/favorites/ids",
  "/api/podcast/favorites",
  "/api/content/notes/sync",
] as const;

/** Reject wrong verbs and unknown paths before bespoke response handlers run. */
export function assertInteractionRequestMethod(
  route: Route,
  allowlist: Partial<
    Record<
      "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
      readonly (string | RegExp)[]
    >
  >,
) {
  const pathname = new URL(route.request().url()).pathname;
  // The **/api/** glob also matches Vite's /src/api modules. They are not API
  // responses and the caller continues their ordinary delivery unchanged.
  if (!pathname.startsWith("/api/")) return;
  const methods = Object.entries(allowlist)
    .filter(([, paths]) =>
      paths.some((path) =>
        typeof path === "string" ? path === pathname : path.test(pathname),
      ),
    )
    .map(([method]) => method);
  expect(
    methods,
    `Unhandled interaction API method/path: ${pathname}`,
  ).toContain(route.request().method());
}

export const interactionRevision = "a".repeat(64);
export const interactionBasis = `sha256:${"b".repeat(64)}`;
export const digestFixture = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Backend-attested content only. State and command envelopes remain no-store. */
export function retentionHeaders(key: string, revision = interactionRevision) {
  return {
    "cache-control": "private, max-age=0",
    "x-noquitlingo-local-retention": "v1",
    "x-noquitlingo-content-key": key,
    "x-noquitlingo-content-revision": revision,
    etag: `"${revision.replace(/^sha256:/, "")}"`,
  };
}

export async function fulfillPlayerCore(
  route: Route,
  bundle: Record<string, unknown>,
) {
  expect(route.request().method()).toBe("GET");
  const metadata = (bundle.metadata ?? {}) as Record<string, unknown>;
  const revision = String(
    metadata.local_content_revision ?? interactionRevision,
  );
  await route.fulfill({
    headers: retentionHeaders(
      `player-core/${encodeURIComponent(String(bundle.id))}/v1`,
      revision,
    ),
    json: {
      ...bundle,
      metadata: {
        ...metadata,
        local_content_revision: revision,
        capabilities: {
          has_audio: true,
          has_text: true,
          has_segments: true,
          has_timeline: true,
          supports_highlight: true,
          ...(metadata.capabilities as object),
        },
      },
    },
  });
}

export function readingUnits(
  itemId: string,
  units: Array<Record<string, unknown>>,
  toc: unknown[] = [],
) {
  return {
    item_id: itemId,
    document_revision: interactionRevision,
    title: itemId,
    offset: 0,
    total_units: units.length,
    has_more: false,
    toc,
    units: units.map((unit, index) => ({ index, ...unit })),
  };
}

export function assertSentenceAnchor(
  anchor: { kind: string; index: number } | undefined,
  total: number,
): asserts anchor is { kind: "sentence"; index: number } {
  expect(anchor?.kind).toBe("sentence");
  expect(Number.isInteger(anchor?.index)).toBe(true);
  expect(anchor?.index).toBeGreaterThanOrEqual(0);
  expect(anchor?.index).toBeLessThan(total);
}

export function contentProgressProtocol(
  sourceId: string,
  total: number,
  initialIndex: number | null = 0,
) {
  let index = initialIndex;
  let completed = false;
  let version = "b".repeat(64);
  const receipts = new Map<string, Record<string, unknown>>();
  const progress = () => ({
    source_type: sourceId.split(":")[0],
    source_id: sourceId,
    document_revision: interactionRevision,
    anchor: index === null ? null : { kind: "sentence", index },
    is_completed: completed,
    progress_version: version,
    updated_at: null,
  });
  const handler: ApiRouteHandler = async (route, url) => {
    const method = route.request().method();
    if (url.pathname === "/api/content/progress/resolve" && method === "GET") {
      expect(url.searchParams.get("source_id")).toBe(sourceId);
      await fulfillJson(route, {
        requested_source_id: sourceId,
        source_type: sourceId.split(":")[0],
        source_id: sourceId,
        document_revision: interactionRevision,
        anchor: {
          kind: "sentence",
          index: Number(url.searchParams.get("anchor_index")),
        },
        total,
        content_version: interactionRevision,
        progress_version: version,
        progress: progress(),
      });
      return true;
    }
    if (url.pathname === "/api/content/progress" && method === "GET") {
      expect(url.searchParams.get("source_id")).toBe(sourceId);
      await fulfillJson(route, progress());
      return true;
    }
    if (url.pathname !== "/api/content/progress/replay" || method !== "POST")
      return false;
    const body = await readJsonBody<{
      source_id: string;
      document_revision: string;
      is_completed?: boolean;
      content_version: string;
      progress_version: string;
      anchor: { kind: string; index: number };
    }>(route);
    expect(body.source_id).toBe(sourceId);
    expect(body.document_revision).toBe(interactionRevision);
    // write_id belongs to the local outbox, not ReadingProgressReplayRequest.
    // The backend confirms a repeated frozen CAS whose exact effect is true.
    expect(body).not.toHaveProperty("write_id");
    assertSentenceAnchor(body.anchor, total);
    const receiptKey = digestFixture(body);
    const previous = receipts.get(receiptKey);
    if (
      previous &&
      index === body.anchor.index &&
      (!body.is_completed || completed)
    ) {
      await fulfillJson(route, progress());
      return true;
    }
    expect(body.content_version).toBe(interactionRevision);
    if (body.progress_version !== version) {
      await fulfillJson(route, { detail: "progress_changed" }, 409);
      return true;
    }
    index = body.anchor.index;
    completed ||= body.is_completed === true;
    version = digestFixture([version, body]);
    const result = progress();
    receipts.set(receiptKey, result);
    await fulfillJson(route, result);
    return true;
  };
  return {
    handler,
    receipts,
    get currentIndex() {
      return index;
    },
  };
}

export const learningEnvelope = {
  protocol_version: 3,
  learning_language: "en",
} as const;

export function studyData(sourceId: string, total: number, currentIndex = 0) {
  return {
    sentence_total: total,
    source_type: sourceId.split(":")[0],
    progress: {
      source_id: sourceId,
      learning_language: "en",
      studied_count: 0,
      clear_count: 0,
      unclear_count: 0,
      current_index: currentIndex,
    },
    studied_indexes: [] as number[],
    studied_responses: {} as Record<string, string>,
    highlights: {
      source_id: sourceId,
      learning_language: "en",
      word_clicks: [] as string[],
      phrase_clicks: [] as string[],
      unclear_sentences: [] as Array<Record<string, unknown>>,
      studied_count: 0,
      clear_count: 0,
    },
  };
}

// Independent server-side identity for the English Reading fixtures.
const lookupText = (text: string) =>
  text.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");

type Evidence = components["schemas"]["LocalLearningCommand"];
type SubjectFixture = {
  domain: "study" | "sentence" | "reading" | "podcast";
  target: string;
  data: Record<string, unknown>;
  revision?: string;
  commands: string[];
  onEvidence?: (evidence: Evidence) => Record<string, unknown> | void;
  beforePrepare?: () => Promise<void>;
};

/** Wire protocol simulator, not a hook/store fake. Only ordinary HTTP can admit
 * the real IndexedDB owner. Exact receipts are immutable across transport retry. */
export function learningProtocol(subjects: SubjectFixture[]) {
  const events: Evidence[] = [];
  const receipts = new Map<string, LearningReceipt>();
  const lookupRecords = new Map<string, { id: number; lastAt: number }>();
  const bases = new Map(
    subjects.map((subject) => [
      `${subject.domain}:${subject.target}`,
      interactionBasis,
    ]),
  );
  const handler: ApiRouteHandler = async (route, url) => {
    const prepared = subjects.find(
      (subject) =>
        url.pathname ===
        `/api/learning/local/prepare/${subject.domain}/${encodeURIComponent(subject.target)}`,
    );
    if (prepared && route.request().method() === "GET") {
      await prepared.beforePrepare?.();
      await route.fulfill({
        headers: { "cache-control": "no-store" },
        json: {
          ...learningEnvelope,
          domain: prepared.domain,
          target: prepared.target,
          basis: bases.get(`${prepared.domain}:${prepared.target}`),
          content_revision: prepared.revision ?? interactionRevision,
          data: prepared.data,
        },
      });
      return true;
    }
    if (
      url.pathname !== "/api/learning/local/evidence" ||
      route.request().method() !== "POST"
    )
      return false;
    const evidence = (await readJsonBody<Evidence>(route)) as Evidence;
    const subject = subjects.find(
      (subject) =>
        subject.domain === evidence.domain &&
        subject.target === evidence.target,
    );
    expect(
      subject,
      "evidence must address an admitted fixture subject",
    ).toBeTruthy();
    expect(evidence).toMatchObject(learningEnvelope);
    if (evidence.domain === "study") {
      expect(evidence.command).toMatchObject({
        value: { source_id: evidence.target, learning_language: "en" },
      });
    }
    expect(evidence.operation_id).toMatch(/^[a-f0-9-]{36}$/);
    expect(evidence.content_revision).toBe(
      subject!.revision ?? interactionRevision,
    );
    expect(subject!.commands).toContain(evidence.command.type);
    const previous = receipts.get(evidence.operation_id);
    if (previous) {
      expect(
        events.find((event) => event.operation_id === evidence.operation_id),
      ).toEqual(evidence);
      await fulfillJson(route, previous);
      return true;
    }
    if (evidence.basis.startsWith("after:")) {
      const predecessor = receipts.get(evidence.basis.slice(6));
      expect(predecessor).toMatchObject({
        domain: evidence.domain,
        target: evidence.target,
        content_revision: evidence.content_revision,
      });
    } else {
      expect(evidence.basis).toBe(
        bases.get(`${evidence.domain}:${evidence.target}`),
      );
    }
    if (
      "session" in evidence.command &&
      typeof evidence.command.session === "string"
    ) {
      expect(receipts.get(evidence.command.session)?.command_type).toBe(
        `${evidence.domain}.start`,
      );
    }
    let result: Record<string, unknown> = {};
    if (evidence.command.type === "study.record") {
      const data = subject!.data as ReturnType<typeof studyData>;
      const value = evidence.command.value;
      const index = Number(value.sentence_index);
      expect(index).toBeGreaterThanOrEqual(0);
      expect(index).toBeLessThan(data.sentence_total);
      if (!data.studied_indexes.includes(index))
        data.studied_indexes.push(index);
      data.studied_responses[String(index)] = String(value.initial_response);
      const clear = Object.values(data.studied_responses).filter(
        (value) => value === "clear",
      ).length;
      data.progress = {
        ...data.progress,
        studied_count: data.studied_indexes.length,
        clear_count: clear,
        unclear_count: data.studied_indexes.length - clear,
        current_index: Math.max(data.progress.current_index, index + 1),
      };
      data.highlights.studied_count = data.progress.studied_count;
      data.highlights.clear_count = clear;
      data.highlights.unclear_sentences =
        data.highlights.unclear_sentences.filter(
          (row) => row.sentence_index !== index,
        );
      if (value.initial_response === "unclear") {
        const observations = (value.interaction_events ?? []) as Array<{
          action?: string;
          stage?: number;
        }>;
        data.highlights.unclear_sentences.push({
          sentence_index: index,
          unclear_choice: value.unclear_choice,
          max_simplify_stage: Math.max(
            0,
            ...observations.flatMap(({ action, stage }) =>
              action === "simplify_stage" &&
              typeof stage === "number" &&
              Number.isInteger(stage)
                ? [stage]
                : [],
            ),
          ),
        });
      }
      result.success = true;
    }
    if (evidence.domain === "study") {
      const data = subject!.data as ReturnType<typeof studyData>;
      result = {
        ...result,
        learning_language: "en",
        progress: data.progress,
        studied_indexes: data.studied_indexes,
        studied_responses: data.studied_responses,
        highlights: data.highlights,
      };
      if (evidence.command.type === "reading.lookup") {
        const value = evidence.command.value;
        expect(value.source_type).toBe(data.source_type);
        expect(Number.isInteger(value.sentence_index)).toBe(true);
        expect(value.sentence_index).toBeGreaterThanOrEqual(0);
        expect(value.sentence_index).toBeLessThan(data.sentence_total);
        expect(value.context_sentence).toMatch(/\S/);
        expect(value.word).toMatch(/\S/);
        const canonicalText = lookupText(value.word).replace(/[‘’]/g, "'");
        const itemType = canonicalText.includes(" ") ? "phrase" : "word";
        expect(value.item_type).toBe(itemType);
        // A new operation gets its own receipt, not necessarily a new log row.
        // Use server time, independent of the browser's cache-expiry clock.
        const key = digestFixture([
          evidence.learning_language,
          itemType,
          canonicalText,
          value.source_type,
          value.source_id.normalize("NFKC").trim(),
          lookupText(value.context_sentence),
        ]);
        const record = lookupRecords.get(key);
        const now = Date.now();
        const id = record?.id ?? lookupRecords.size + 1;
        const status: VocabularyLogWriteResponse["status"] = !record
          ? "logged"
          : now - record.lastAt < 60_000
            ? "duplicate_skipped"
            : "repeat_recorded";
        if (status !== "duplicate_skipped")
          lookupRecords.set(key, { id, lastAt: now });
        Object.assign(result, {
          id,
          status,
          canonical_text: canonicalText,
          item_type: itemType,
        });
      }
    }
    events.push(structuredClone(evidence));
    result = { ...result, ...subject!.onEvidence?.(evidence) };
    const basis = `sha256:${digestFixture(evidence.operation_id)}`;
    bases.set(`${evidence.domain}:${evidence.target}`, basis);
    const receipt = structuredClone({
      ...learningEnvelope,
      operation_id: evidence.operation_id,
      domain: evidence.domain,
      target: evidence.target,
      content_revision: evidence.content_revision,
      command_type: evidence.command.type,
      basis,
      result,
    });
    receipts.set(evidence.operation_id, receipt);
    await route.fulfill({
      headers: { "cache-control": "no-store" },
      json: receipt,
    });
    return true;
  };
  return { handler, events, receipts };
}

/** Unrelated reads are explicitly enumerated, never fallback 200. */
export async function fulfillIdleInteractionRoute(route: Route, url: URL) {
  if (route.request().method() !== "GET") return false;
  if (await fulfillClientCapabilitiesRoute(route, url)) return true;
  if (
    [
      "/api/podcast-review/local/prepare/new",
      "/api/podcast-review/local/prepare/due",
    ].includes(url.pathname)
  ) {
    await fulfillJson(route, {
      protocol_version: 1,
      queue_kind: url.pathname.endsWith("/new") ? "new" : "due",
      session_id: null,
      prepared_at: new Date().toISOString(),
      items: [],
      inventory: {
        due_count: 0,
        new_count: 0,
        pending_sync_count: 0,
        upload_failed_count: 0,
        next_due_at: null,
        first_new_clip: null,
        first_due_clip: null,
      },
    });
    return true;
  }
  if (
    [
      "/api/podcast/playlists",
      "/api/podcast/feeds",
      "/api/podcast/recently-played",
    ].includes(url.pathname)
  ) {
    await fulfillJson(route, []);
    return true;
  }
  if (url.pathname === "/api/podcast/favorites/ids") {
    await fulfillJson(route, { episode_ids: [] });
    return true;
  }
  if (url.pathname === "/api/podcast/favorites") {
    expect(url.searchParams.get("limit")).toBe("50");
    expect(url.searchParams.get("offset")).toBe("0");
    await fulfillJson(route, []);
    return true;
  }
  if (url.pathname === "/api/content/notes/sync") {
    expect(url.searchParams.get("limit")).toBe("100");
    expect(url.searchParams.has("after_id")).toBe(false);
    await fulfillJson(route, { items: [], next_id: null });
    return true;
  }
  return false;
}

/** Read-only inspection through the existing scoped bookmark storage port. */
export async function readCanonicalBookmark(
  page: Page,
  sourceId: string,
  revision: string,
) {
  return page.evaluate(
    async ({ sourceId, revision }) => {
      const storagePath = "/src/utils/webReadingProgressStorage.ts";
      const authPath = "/src/api/auth.ts";
      const storage = (
        await import(/* @vite-ignore */ storagePath)
      ).getWebReadingProgressStorage();
      const scope = (
        await import(/* @vite-ignore */ authPath)
      ).getAuthSessionScope();
      if (!scope) throw new Error("Canonical bookmark has no admitted account");
      const [origin, account] = JSON.parse(scope);
      const prefix = `noquitlingo:reading-bookmark:v1:${encodeURIComponent(account)}:${encodeURIComponent(origin)}:`;
      const keys: string[] = await storage.readReadingProgressKeys();
      const key = keys.find(
        (key) =>
          key.startsWith(prefix) &&
          key.endsWith(`:${encodeURIComponent(sourceId)}:${revision}`),
      );
      return key ? JSON.parse(await storage.getItem(key)) : null;
    },
    { sourceId, revision },
  );
}

type BookmarkWriteControl = {
  mode: "normal" | "fail" | "hold";
  attempts: number;
  release?: () => void;
};

export interface InteractionWindow extends Window {
  __interactionBookmarkWrite?: BookmarkWriteControl;
  __interactionBusinessWriteFailure?: { enabled: boolean; attempts: number };
  __interactionSummaryReadFailure?: {
    enabled: boolean;
    attempts: number;
    armed: boolean;
  };
}

/** Failure/delay at the actual scoped Web storage port, not owner/hook state. */
export async function installCanonicalBookmarkWriteControl(page: Page) {
  await page.evaluate(async () => {
    const path = "/src/utils/webReadingProgressStorage.ts";
    const storage = (
      await import(/* @vite-ignore */ path)
    ).getWebReadingProgressStorage();
    const setItem = storage.setItem.bind(storage);
    const state: BookmarkWriteControl = {
      mode: "normal",
      attempts: 0,
      release: undefined,
    };
    const host: InteractionWindow = window;
    host.__interactionBookmarkWrite = state;
    storage.setItem = async (key: string, raw: string) => {
      if (key.includes(":reading-bookmark:v1:") && JSON.parse(raw).pending) {
        state.attempts++;
        if (state.mode === "fail")
          throw new DOMException("Fixture disk full", "QuotaExceededError");
        if (state.mode === "hold")
          await new Promise<void>((resolve) => {
            state.release = resolve;
          });
      }
      return setItem(key, raw);
    };
  });
}

export async function setCanonicalBookmarkWriteMode(
  page: Page,
  mode: BookmarkWriteControl["mode"],
  release = false,
) {
  await page.evaluate(
    ({ mode, release }) => {
      const { __interactionBookmarkWrite: state }: InteractionWindow = window;
      if (!state) throw new Error("Bookmark write control not installed");
      state.mode = mode;
      if (release) {
        state.release?.();
        state.release = undefined;
      }
    },
    { mode, release },
  );
}

/** Assertion-only view of records created by ordinary API admission/commands.
 * Never creates the database, writes rows, or feeds hook/query state. */
export async function readCommittedBusinessRows(
  page: Page,
  collection: string,
) {
  return page.evaluate(async (collection) => {
    const databases = await indexedDB.databases();
    if (!databases.some((entry) => entry.name === "noquitlingo-client-data"))
      throw new Error("Business owner has not opened its durable database");
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("noquitlingo-client-data");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<
        Array<{
          collection: string;
          id: string;
          value: Record<string, unknown>;
          pendingOperation?: string | null;
          operationCount: number;
        }>
      >((resolve, reject) => {
        // Inspect each scoped entity and its journal in the same committed view.
        const transaction = database.transaction(
          ["records", "operations"],
          "readonly",
        );
        const request = transaction.objectStore("records").getAll();
        const operations = transaction
          .objectStore("operations")
          .index("entity");
        request.onsuccess = () => {
          const rows = request.result.filter(
            (row) => row.collection === collection,
          );
          const counts = rows.map((row) =>
            operations.count([row.scope, collection, row.id]),
          );
          transaction.oncomplete = () =>
            resolve(
              rows.map((row, index) => ({
                ...row,
                operationCount: counts[index].result,
              })),
            );
        };
        transaction.onabort = transaction.onerror = () =>
          reject(transaction.error);
      });
    } finally {
      database.close();
    }
  }, collection);
}

export async function installBusinessWriteFailure(page: Page) {
  await page.addInitScript(() => {
    const state = { enabled: false, attempts: 0 };
    const host: InteractionWindow = window;
    host.__interactionBusinessWriteFailure = state;
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (names, mode, options) {
      const stores = typeof names === "string" ? [names] : Array.from(names);
      if (
        state.enabled &&
        this.name === "noquitlingo-client-data" &&
        mode === "readwrite" &&
        stores.includes("operations")
      ) {
        state.attempts++;
        throw new DOMException(
          "Fixture durable write unavailable",
          "QuotaExceededError",
        );
      }
      return transaction.call(this, names, mode, options);
    };
  });
}
export async function setBusinessWriteFailure(page: Page, enabled: boolean) {
  await page.evaluate((enabled) => {
    const { __interactionBusinessWriteFailure: state }: InteractionWindow =
      window;
    if (!state) throw new Error("Business write failure control not installed");
    state.enabled = enabled;
  }, enabled);
}

/** Fail the real read-only storage boundary only AFTER the final observation's
 * transaction commits. No private record seeding or learning API/hook replacement. */
export async function installStudySummaryReadFailure(
  page: Page,
  sourceId: string,
  total: number,
) {
  await page.addInitScript(
    ({ sourceId, total }) => {
      const state = { enabled: false, attempts: 0, armed: true };
      const host: InteractionWindow = window;
      host.__interactionSummaryReadFailure = state;
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, ...args) {
        const request = put.call(this, value, ...args);
        if (
          this.transaction.db.name === "noquitlingo-client-data" &&
          this.name === "records" &&
          value?.collection === "review-items" &&
          value?.value?.data?.progress?.source_id === sourceId &&
          value.value.data.progress.studied_count === total &&
          value.value.head
        ) {
          this.transaction.addEventListener(
            "complete",
            () => {
              // A later replay/publication must not re-enable a fault that the
              // test explicitly cleared before retrying the summary.
              if (!state.armed) return;
              state.armed = false;
              state.enabled = true;
            },
            { once: true },
          );
        }
        return request;
      };
      const transaction = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (names, mode, options) {
        const stores = typeof names === "string" ? [names] : Array.from(names);
        if (
          state.enabled &&
          this.name === "noquitlingo-client-data" &&
          mode === "readonly" &&
          stores.includes("records")
        ) {
          state.attempts++;
          throw new DOMException(
            "Fixture storage read unavailable",
            "UnknownError",
          );
        }
        return transaction.call(this, names, mode, options);
      };
    },
    { sourceId, total },
  );
}

export async function fulfillActivityReceipt(route: Route) {
  expect(route.request().method()).toBe("POST");
  const body = await readJsonBody<{ event_id: string }>(route);
  expect(body.event_id).toBeTruthy();
  await fulfillJson(route, { status: "ok", event_id: body.event_id });
}
