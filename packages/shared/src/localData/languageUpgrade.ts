import type { LocalCheckpoint, LocalOperation, LocalRecord } from "./contracts";
import { localInputDigest } from "./identity";
import { localValue } from "./validation";

// A storage revision, never a server basis. Preserve the original session
// payload and ID; the audio owner still pins outstanding evidence by parent.
export const HELD_CLIP_SESSION_REVISION = "clip:unscoped:v3";

// Frozen v3 client-store facts, not current account preferences, language
// detection, or a compatibility wire protocol. Only these English-only owners
// can be attributed. Unrecognized rows stay in place for reconciliation.
const scopeKey = (scope: string, id: string) => JSON.stringify([scope, id]);
const empty = { phrases: [], words: [] };
// A confirmed v2 empty response produced no page records. Only its exact
// server digest distinguishes this from lost/unpublished pages.
const emptyRevision = `v2:sha256:${localInputDigest({ mastered: empty, schema_version: 2, unfamiliar: empty, wordbook: empty })}`;
const legacyBook = /^book:([1-9]\d*)$/;
const legacyStudy = /^study:([0-9a-f]{64})$/;
const legacyMastery = /^mastery:[0-9a-f]{64}$/;
const lifetime =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const english = (value: unknown) => value === undefined || value === "en";
const entries = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.every((item) => typeof item === "string" && !!item);
function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** One instance per atomic version change. Visit records first, then checkpoints
 * and operations. Keep only publication counts and pending entity references,
 * never a copy of the store or an operation's original intent. */
export class LanguageUpgrade {
  private readonly pending = new Map<string, string>();
  private readonly pages = new Map<
    string,
    { count: number; entries: number; ends: Map<string, number> }
  >();
  private readonly bookSizes = new Map<string, number>();
  private readonly invalidBooks = new Set<string>();

  record(scope: string, row: LocalRecord): LocalRecord | undefined {
    const value = object(row.value);
    if (!value) return;
    let updated: LocalRecord | undefined;
    if (
      row.collection === "vocabulary" &&
      row.parent === "mastery" &&
      legacyMastery.test(row.id)
    ) {
      const { canonical_text: text, item_type: kind, mastered } = value;
      if (
        !english(value.learning_language) ||
        typeof text !== "string" ||
        !text ||
        typeof mastered !== "boolean" ||
        kind !== (text.includes(" ") ? "phrase" : "word") ||
        row.id !== `mastery:${localInputDigest(text)}`
      )
        return;
      updated = {
        ...row,
        id: `mastery:en:${localInputDigest(["en", kind, text])}`,
        parent: "mastery:en",
        value: localValue({ ...value, learning_language: "en" }),
      };
    } else if (
      row.collection === "wordbooks" &&
      row.parent === "books" &&
      legacyBook.test(row.id)
    ) {
      const item = object(value.item);
      if (
        !item ||
        !english(item.learning_language) ||
        !Number.isSafeInteger(item.id) ||
        row.id !== `book:${item.id}` ||
        typeof item.lifetime_id !== "string" ||
        !lifetime.test(item.lifetime_id) ||
        typeof value.deleted !== "boolean" ||
        !Number.isSafeInteger(item.entry_count)
      ) {
        this.invalidBooks.add(scope);
        return;
      }
      const book = {
        item: { learning_language: "en", ...item },
        deleted: value.deleted,
      };
      this.bookSizes.set(
        scopeKey(scope, `${item.id}:${item.lifetime_id}`),
        item.entry_count as number,
      );
      updated = {
        ...row,
        id: `book:en:${item.id}`,
        parent: "books:en",
        value: localValue(book),
        revision: localInputDigest(book),
      };
    } else if (
      row.collection === "review-sessions" &&
      (row.parent === "clip:sessions" ||
        (!row.parent &&
          row.id.startsWith("local:") &&
          Array.isArray(value.selection)))
    ) {
      return {
        ...row,
        parent: "clip:sessions",
        revision: HELD_CLIP_SESSION_REVISION,
      };
    } else if (
      row.collection === "review-items" &&
      /^clip:answer:[1-9]\d*$/.test(row.id)
    ) {
      // Retain the old answer and its session reference, but do not let an
      // unconfirmed answer hide a freshly prepared Clip or be overwritten by it.
      updated = {
        ...row,
        id: row.id.replace("clip:answer:", "clip:held-answer:"),
      };
    } else if (row.collection === "review-items") {
      const snapshot = object(value.snapshot),
        data = object(value.data);
      if (
        !snapshot ||
        !data ||
        !english(snapshot.learning_language) ||
        typeof snapshot.target !== "string" ||
        row.id !== `${snapshot.domain}:${localInputDigest(snapshot.target)}` ||
        !["reading-target", "study", "podcast", "reading", "sentence"].includes(
          String(snapshot.domain),
        ) ||
        snapshot.protocol_version !==
          (snapshot.domain === "reading-target" ? 2 : 1)
      )
        return;
      const target = object(data.target);
      if (
        snapshot.domain === "reading-target" &&
        (!target ||
          !english(target.learning_language) ||
          target.id !== snapshot.target)
      )
        return;
      // The old basis and any in-flight attempt remain exact evidence. Active
      // subjects require a new server preparation before they can accept writes.
      updated = {
        ...row,
        id: row.id.replace(legacyStudy, "study:v3:en:$1"),
        parent: snapshot.domain === "study" ? "study:en" : row.parent,
        value: localValue({
          ...value,
          snapshot: { ...snapshot, learning_language: "en" },
          ...(target
            ? {
                data: {
                  ...data,
                  target: { ...target, learning_language: "en" },
                },
              }
            : {}),
          requiresPreparation: true,
          ...(value.head || row.pendingOperation
            ? { failure: value.failure ?? "conflict" }
            : {}),
        }),
      };
    } else {
      const wordbook =
        row.collection === "wordbooks" &&
        /^wordbook:[1-9]\d*:[a-f0-9-]{36}:/.test(row.parent);
      const highlight =
        row.collection === "vocabulary" &&
        row.parent.startsWith("highlights:") &&
        !row.parent.startsWith("highlights:en:");
      if (!wordbook && !highlight) return;
      const key = scopeKey(scope, row.parent);
      const batch = this.pages.get(key) ?? {
        count: 0,
        entries: 0,
        ends: new Map<string, number>(),
      };
      this.pages.set(key, batch);
      const page = wordbook ? value : object(value.entries);
      const suffix = row.id.startsWith(row.parent + ":")
        ? row.id.slice(row.parent.length + 1)
        : "";
      const match = wordbook
        ? /^(0|[1-9]\d*)$/.exec(suffix)
        : /^(wordbook|unfamiliar|mastered):(words|phrases):(0|[1-9]\d*)$/.exec(
            suffix,
          );
      const offset = Number(match?.at(-1));
      const size = wordbook ? 200 : 100;
      if (
        !match ||
        !page ||
        !entries(page.words) ||
        !entries(page.phrases) ||
        !english(value.learning_language) ||
        !Number.isSafeInteger(offset) ||
        offset % size ||
        (highlight &&
          (value.group !== match[1] ||
            (match[2] === "words" ? page.phrases : page.words).length))
      ) {
        batch.count = NaN;
        return;
      }
      const count = page.words.length + page.phrases.length;
      if (count > size || (!count && (highlight || offset))) {
        batch.count = NaN;
        return;
      }
      // Distinct primary keys, fixed offsets and no overlaps: summed length
      // must reach the largest end in each series or some page is missing.
      const series = wordbook ? "entries" : match[1] + ":" + match[2];
      batch.ends.set(
        series,
        Math.max(batch.ends.get(series) ?? 0, offset + count),
      );
      batch.entries += count;
      batch.count++;
      const parent = row.parent.replace(":", ":en:");
      updated = {
        ...row,
        id: parent + row.id.slice(row.parent.length),
        parent,
        ...(wordbook ? { revision: row.parent } : {}),
      };
    }
    if (row.order === row.id) updated.order = updated.id;
    if (row.pendingOperation)
      this.pending.set(scopeKey(scope, row.id), updated.id);
    return updated;
  }

  checkpoint(scope: string, row: LocalCheckpoint): LocalCheckpoint | undefined {
    if (row.id === "vocabulary:edits" || row.id === "vocabulary:wordbooks") {
      if (row.id === "vocabulary:wordbooks" && this.invalidBooks.has(scope))
        return;
      return { ...row, id: `${row.id}:en` };
    }
    if (/^learning:edit:study:[a-f0-9]{64}$/.test(row.id))
      return { ...row, id: row.id.replace("study:", "study:v3:en:") };
    // A partial v3 download is never continued with a v4 network response.
    if (!row.snapshot || row.coverage !== "complete") return;
    const batch = this.pages.get(scopeKey(scope, row.snapshot));
    const pages = batch?.count ?? 0;
    if (
      !Number.isSafeInteger(pages) ||
      (batch &&
        batch.entries !==
          Array.from(batch.ends.values()).reduce(
            (total, end) => total + end,
            0,
          ))
    )
      return;
    const snapshot = row.snapshot.replace(":", ":en:");
    if (
      row.id === "vocabulary:highlights" &&
      row.recipe === 2 &&
      row.snapshot.startsWith("highlights:") &&
      /^v2:sha256:[a-f0-9]{64}$/.test(String(object(row.cursor)?.revision))
    ) {
      if ((object(row.cursor)?.revision === emptyRevision) !== (pages === 0))
        return;
      // The local reader recomputes its own v3 digest. No v2 validator is reused.
      return {
        ...row,
        id: "vocabulary:highlights:v3:en",
        snapshot,
        recipe: 3,
        cursor: { pages },
      };
    }
    const book = /^wordbook:active:([1-9]\d*:[a-f0-9-]{36})$/.exec(row.id)?.[1];
    if (book && row.snapshot.startsWith(`wordbook:${book}:`)) {
      const count = this.bookSizes.get(scopeKey(scope, book));
      if (
        count !== undefined &&
        batch?.entries === count &&
        pages === Math.max(1, Math.ceil(count / 200))
      )
        return {
          ...row,
          id: `wordbook:active:en:${book}`,
          snapshot,
          cursor: { pages, revision: row.snapshot },
        };
    }
  }

  operation(scope: string, row: LocalOperation): LocalOperation | undefined {
    if (
      row.command === "podcast-clip.evidence" ||
      row.command === "podcast-clip.practice"
    )
      return row.state === "pending"
        ? { ...row, state: "conflict" }
        : undefined;
    if (
      !["vocabulary.mastery", "wordbooks.edit", "learning.evidence"].includes(
        row.command,
      )
    )
      return;
    // These wire bodies predate required languages and/or protocol 3. Even
    // when the local owner is known, its request may already be receipted.
    // Never change the payload, predecessor, operation ID, or submission order.
    return {
      ...row,
      entityId: this.pending.get(scopeKey(scope, row.entityId)) ?? row.entityId,
      state: row.state === "pending" ? "conflict" : row.state,
    };
  }
}
