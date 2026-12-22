import type {
  ContentAnchor,
  ContentProgressResponse,
  ReadingProgressResolution,
} from "@lumoralingo/api";
import { CacheReadError } from "../clientCache/errors";
import type { ReadingProgressBinding } from "./readingProgressBinding";
import {
  newReadingProgressWriteId,
  parseReadingProgressReplayBasis,
  parseReadingProgressSnapshot,
  withReadingProgressStore,
  type ReadingProgressSnapshot,
  type ReadingProgressStorage,
} from "./readingProgressOutbox";

export interface ReadingBookmarkIdentity {
  sourceType: "epub" | "plain_text";
  sourceId: string;
  coreRevision: string;
  documentRevision: string | null;
  kind: ContentAnchor["kind"];
  total: number;
}
type Basis = Pick<
  ReadingProgressResolution,
  "content_version" | "progress_version"
>;
export interface ReadingBookmark {
  version: 1;
  identity: ReadingBookmarkIdentity;
  anchor: ContentAnchor;
  completed: boolean;
  writeId: string;
  pending: boolean;
  basis: Basis | null;
  conflict?: ReadingProgressResolution;
  alternatives?: Array<
    Pick<ReadingBookmark, "anchor" | "writeId" | "completed" | "basis">
  >;
  /** Persist before deleting an ACKed/superseded outbox slot. A crash between
   * these writes must not resurrect an older position or repeat a decision. */
  confirmed?: { key: string; raw: string };
}
export interface ReadingBookmarkSnapshot {
  key: string;
  raw: string;
  value: ReadingBookmark;
}
export interface ReadingBookmarkOwner {
  storage: ReadingProgressStorage;
  binding: ReadingProgressBinding;
  identity: ReadingBookmarkIdentity;
  signal: AbortSignal;
}
const token = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const sameAnchor = (a: ContentAnchor | null, b: ContentAnchor | null) =>
  a?.kind === b?.kind && a?.index === b?.index;
function validAnchor(
  anchor: ContentAnchor | null | undefined,
  identity: ReadingBookmarkIdentity,
) {
  return (
    anchor?.kind === identity.kind &&
    Number.isSafeInteger(anchor.index) &&
    anchor.index >= 0 &&
    anchor.index < identity.total
  );
}
export function readingBookmarkKey(
  binding: ReadingProgressBinding,
  identity: ReadingBookmarkIdentity,
): string {
  if (
    !token(identity.coreRevision) ||
    !identity.sourceId ||
    !["epub", "plain_text"].includes(identity.sourceType) ||
    !["sentence", "page"].includes(identity.kind) ||
    !Number.isSafeInteger(identity.total) ||
    identity.total <= 0
  )
    throw new Error("Invalid Reading bookmark identity");
  return `${binding.pendingKey(identity.sourceType, identity.sourceId).replace(":content-progress-pending:v1:", ":reading-bookmark:v1:")}:${identity.coreRevision}`;
}
export function parseReadingBookmark(
  key: string,
  raw: string | null,
  identity: ReadingBookmarkIdentity,
): ReadingBookmarkSnapshot | null {
  if (raw === null) return null;
  const value = JSON.parse(raw) as ReadingBookmark;
  const stored = value?.identity;
  if (
    value.version !== 1 ||
    !stored ||
    stored.sourceType !== identity.sourceType ||
    stored.sourceId !== identity.sourceId ||
    stored.coreRevision !== identity.coreRevision ||
    stored.kind !== identity.kind ||
    stored.total !== identity.total ||
    (stored.documentRevision !== null &&
      stored.documentRevision !== identity.documentRevision) ||
    !validAnchor(value.anchor, identity) ||
    typeof value.completed !== "boolean" ||
    typeof value.pending !== "boolean" ||
    typeof value.writeId !== "string" ||
    !value.writeId ||
    (value.basis !== null &&
      (!token(value.basis?.content_version) ||
        !token(value.basis?.progress_version))) ||
    (value.confirmed !== undefined &&
      (typeof value.confirmed.key !== "string" ||
        typeof value.confirmed.raw !== "string"))
  )
    throw new Error("Invalid Reading bookmark"); // Never silently erase a malformed business row.
  if (
    value.alternatives !== undefined &&
    (!Array.isArray(value.alternatives) ||
      value.alternatives.some(
        (candidate) =>
          !validAnchor(candidate.anchor, identity) ||
          typeof candidate.writeId !== "string" ||
          !candidate.writeId ||
          typeof candidate.completed !== "boolean" ||
          (candidate.basis !== null &&
            (!token(candidate.basis?.content_version) ||
              !token(candidate.basis?.progress_version))),
      ))
  )
    throw new Error("Invalid Reading alternatives");
  if (value.conflict) assertReadingBookmarkResolution(identity, value.conflict);
  return { key, raw, value: { ...value, identity: { ...identity } } };
}
function transaction<T>(
  owner: ReadingBookmarkOwner,
  work: (key: string, check: () => void) => Promise<T>,
) {
  return withReadingProgressStore(
    owner.storage,
    owner.binding,
    owner.signal,
    (check) => work(readingBookmarkKey(owner.binding, owner.identity), check),
  );
}
async function read(owner: ReadingBookmarkOwner, key: string) {
  return parseReadingBookmark(
    key,
    await owner.storage.getItem(key),
    owner.identity,
  );
}
async function put(
  owner: ReadingBookmarkOwner,
  key: string,
  value: ReadingBookmark,
): Promise<ReadingBookmarkSnapshot> {
  const raw = JSON.stringify(value);
  await owner.storage.setItem(key, raw);
  return { key, raw, value };
}
export function readReadingBookmark(owner: ReadingBookmarkOwner) {
  return transaction(owner, async (key, check) => {
    const current = await read(owner, key);
    check();
    return current;
  });
}
/** One-time restoration may fill a genuinely missing canonical row, never
 * replace an intentional bookmark (including zero) saved by another owner. */
export function restoreReadingBookmarkIfAbsent(
  owner: ReadingBookmarkOwner,
  anchor: ContentAnchor,
) {
  if (!validAnchor(anchor, owner.identity))
    return Promise.reject(new Error("Invalid Reading anchor"));
  return transaction(owner, async (key, check) => {
    const current = await read(owner, key);
    check();
    if (current) return current;
    const saved = await put(owner, key, {
      version: 1,
      identity: { ...owner.identity },
      anchor: { ...anchor },
      completed: anchor.index === owner.identity.total - 1,
      writeId: newReadingProgressWriteId(),
      pending: true,
      basis: null,
    });
    check();
    return saved;
  });
}
/** Navigation changes the desired bookmark, never an in-flight outbox receipt. */
export function saveReadingBookmark(
  owner: ReadingBookmarkOwner,
  anchor: ContentAnchor,
  expected?: ReadingBookmarkSnapshot | null,
) {
  if (!validAnchor(anchor, owner.identity))
    return Promise.reject(new Error("Invalid Reading anchor"));
  return transaction(owner, async (key, check) => {
    const current = await read(owner, key);
    check();
    // Opening a one-page unit seeds index zero before the page is displayed.
    // The first real view still needs to persist completion at that same index.
    const atEnd = anchor.index === owner.identity.total - 1;
    if (
      current &&
      sameAnchor(current.value.anchor, anchor) &&
      (!atEnd || current.value.completed)
    )
      return current;
    const diverged =
      expected !== undefined &&
      current !== null &&
      current.value.writeId !== expected?.value.writeId;
    const alternatives = (current?.value.alternatives ?? []).filter(
      (candidate) => candidate.writeId !== expected?.value.writeId,
    );
    if (
      diverged &&
      !alternatives.some(
        (candidate) => candidate.writeId === current.value.writeId,
      )
    ) {
      const { anchor, writeId, completed, basis } = current.value;
      alternatives.push({ anchor, writeId, completed, basis });
    }
    const value: ReadingBookmark = {
      ...(current?.value ?? {}),
      version: 1,
      identity: { ...owner.identity },
      anchor: { ...anchor },
      completed: Boolean(current?.value.completed) || atEnd,
      writeId: newReadingProgressWriteId(),
      pending: true,
      basis: diverged
        ? (expected?.value.basis ?? null)
        : (current?.value.basis ?? null),
      ...(alternatives.length ? { alternatives } : { alternatives: undefined }),
    };
    const saved = await put(owner, key, value);
    check();
    return saved;
  });
}
export function assertReadingBookmarkResolution(
  identity: ReadingBookmarkIdentity,
  resolution: ReadingProgressResolution,
) {
  if (
    !identity.documentRevision ||
    resolution.document_revision !== identity.documentRevision ||
    !parseReadingProgressReplayBasis(resolution) ||
    resolution.source_type !== identity.sourceType ||
    resolution.requested_source_id !== identity.sourceId ||
    resolution.source_id !== identity.sourceId ||
    resolution.total !== identity.total ||
    !validAnchor(resolution.anchor, identity) ||
    resolution.progress?.source_type !== identity.sourceType ||
    resolution.progress.source_id !== identity.sourceId ||
    (resolution.progress.anchor !== null &&
      !validAnchor(resolution.progress.anchor, identity))
  )
    throw new Error("Reading document changed");
}
function basis(resolution: ReadingProgressResolution): Basis {
  return {
    content_version: resolution.content_version,
    progress_version: resolution.progress_version,
  };
}
/** Returns a conflict rather than taking a freshly read server version as
 * permission to overwrite an independent position. No viewport changes here. */
export function observeReadingBookmark(
  owner: ReadingBookmarkOwner,
  expected: ReadingBookmarkSnapshot | null,
  resolution: ReadingProgressResolution,
) {
  assertReadingBookmarkResolution(owner.identity, resolution);
  return transaction(owner, async (key, check) => {
    const current = await read(owner, key);
    check();
    if ((current?.raw ?? null) !== (expected?.raw ?? null))
      return {
        bookmark: current,
        conflict: Boolean(current?.value.conflict),
        obsolete: true,
      };
    const remote = resolution.progress.anchor ?? null;
    if (current?.value.pending) {
      const previous = current.value.basis;
      const compatible =
        !current.value.alternatives?.length &&
        (previous
          ? // content_version binds a particular requested/mapped anchor, so it
            // legitimately changes with navigation. Exact document/source identity
            // was checked above; progress_version is the competing-writer fence.
            // Staging and frozen receipt replay still compare both exact tokens.
            previous.progress_version === resolution.progress_version
          : remote === null || sameAnchor(remote, current.value.anchor));
      if (!compatible) {
        const bookmark = await put(owner, key, {
          ...current.value,
          conflict: resolution,
        });
        check();
        return { bookmark, conflict: true, obsolete: false };
      }
      const bookmark = await put(owner, key, {
        ...current.value,
        conflict: undefined,
        basis: basis(resolution),
        completed:
          current.value.completed || Boolean(resolution.progress.is_completed),
      });
      check();
      return { bookmark, conflict: false, obsolete: false };
    }
    const bookmark = await put(owner, key, {
      version: 1,
      identity: { ...owner.identity },
      anchor: remote ?? { kind: owner.identity.kind, index: 0 },
      completed: Boolean(
        current?.value.completed || resolution.progress.is_completed,
      ),
      writeId:
        current &&
        sameAnchor(
          current.value.anchor,
          remote ?? { kind: owner.identity.kind, index: 0 },
        )
          ? current.value.writeId
          : newReadingProgressWriteId(),
      pending: false,
      basis: basis(resolution),
      ...(current?.value.confirmed
        ? { confirmed: current.value.confirmed }
        : {}),
    });
    check();
    return { bookmark, conflict: false, obsolete: false };
  });
}
/** At most one frozen intent per canonical source. Existing/legacy receipts are
 * returned untouched so their established replay/group owner can reconcile them. */
export function stageReadingBookmark(
  owner: ReadingBookmarkOwner,
  expected: ReadingBookmarkSnapshot,
  resolution: ReadingProgressResolution,
) {
  assertReadingBookmarkResolution(owner.identity, resolution);
  return transaction(owner, async (key, check) => {
    const current = await read(owner, key);
    check();
    if (
      current?.raw !== expected.raw ||
      !current.value.pending ||
      current.value.alternatives?.length
    )
      return null;
    const pendingKey = owner.binding.pendingKey(
      owner.identity.sourceType,
      owner.identity.sourceId,
    );
    const pendingRaw = await owner.storage.getItem(pendingKey);
    check();
    if (pendingRaw !== null) {
      const existing = parseReadingProgressSnapshot(
        pendingKey,
        pendingRaw,
        owner.identity.sourceType,
        owner.identity.sourceId,
      );
      if (!existing) throw new Error("Invalid Reading outbox");
      return existing;
    }
    const observed = current.value.basis;
    if (
      !observed ||
      observed.content_version !== resolution.content_version ||
      observed.progress_version !== resolution.progress_version ||
      !sameAnchor(current.value.anchor, resolution.anchor)
    )
      return null;
    const raw = JSON.stringify({
      source_type: owner.identity.sourceType,
      source_id: owner.identity.sourceId,
      document_revision: owner.identity.documentRevision,
      anchor: current.value.anchor,
      local_core_revision: owner.identity.coreRevision,
      is_completed: current.value.completed,
      write_id: current.value.writeId,
      saved_at: new Date().toISOString(),
      replay_basis: parseReadingProgressReplayBasis(resolution),
    });
    await owner.storage.setItem(pendingKey, raw);
    check();
    return parseReadingProgressSnapshot(
      pendingKey,
      raw,
      owner.identity.sourceType,
      owner.identity.sourceId,
    )!;
  });
}
/** The bookmark confirmation is durable BEFORE outbox removal. Newer A→B→A
 * navigation cannot be cleared by equal coordinates or an older write ID. */
export function acknowledgeReadingBookmark(
  owner: ReadingBookmarkOwner,
  receipt: ReadingProgressSnapshot,
  response: ContentProgressResponse,
) {
  if (
    receipt.key !==
      owner.binding.pendingKey(
        owner.identity.sourceType,
        owner.identity.sourceId,
      ) ||
    receipt.request.source_id !== owner.identity.sourceId ||
    receipt.request.source_type !== owner.identity.sourceType ||
    receipt.localCoreRevision !== owner.identity.coreRevision ||
    receipt.request.document_revision !== owner.identity.documentRevision ||
    response.source_id !== owner.identity.sourceId ||
    response.source_type !== owner.identity.sourceType ||
    !sameAnchor(response.anchor, receipt.replayBasis?.anchor ?? null) ||
    !token(response.progress_version) ||
    !receipt.replayBasis
  )
    return Promise.reject(new Error("Reading acknowledgement mismatch"));
  return transaction(owner, async (key, check) => {
    const current = await read(owner, key);
    check();
    if (!current || (await owner.storage.getItem(receipt.key)) !== receipt.raw)
      return false;
    check();
    if (current.value.confirmed?.raw !== receipt.raw) {
      if (
        current.value.basis?.content_version !==
          receipt.replayBasis!.content_version ||
        current.value.basis.progress_version !==
          receipt.replayBasis!.progress_version
      )
        return false;
      await put(owner, key, {
        ...current.value,
        conflict: undefined,
        pending:
          Boolean(current.value.alternatives?.length) ||
          (current.value.writeId === receipt.writeId
            ? false
            : current.value.pending),
        completed: current.value.completed || Boolean(response.is_completed),
        basis: {
          content_version: receipt.replayBasis!.content_version,
          progress_version: response.progress_version!,
        },
        confirmed: { key: receipt.key, raw: receipt.raw },
      });
      check();
    }
    await owner.storage.removeItem(receipt.key);
    check();
    return true;
  });
}
/** Resolve ambiguity to the server without overwriting a concurrently saved
 * bookmark. Persist the result BEFORE retiring the captured outbox intent. */
export function acceptRemoteReadingBookmark(
  owner: ReadingBookmarkOwner,
  expected: ReadingBookmarkSnapshot,
  receipt: ReadingProgressSnapshot | null,
  resolution: ReadingProgressResolution,
) {
  assertReadingBookmarkResolution(owner.identity, resolution);
  if (
    receipt &&
    (receipt.key !==
      owner.binding.pendingKey(
        owner.identity.sourceType,
        owner.identity.sourceId,
      ) ||
      receipt.request.source_id !== owner.identity.sourceId ||
      receipt.request.source_type !== owner.identity.sourceType)
  )
    return Promise.reject(new Error("Reading choice identity mismatch"));
  return transaction(owner, async (key, check) => {
    const current = await read(owner, key);
    const pendingKey = owner.binding.pendingKey(
      owner.identity.sourceType,
      owner.identity.sourceId,
    );
    const raw = await owner.storage.getItem(pendingKey);
    check();
    if (current?.raw !== expected.raw || raw !== (receipt?.raw ?? null))
      throw new CacheReadError("obsolete", "storage-fence");
    const value: ReadingBookmark = {
      ...current.value,
      alternatives: undefined,
      anchor: resolution.progress.anchor ?? {
        kind: owner.identity.kind,
        index: 0,
      },
      basis: basis(resolution),
      writeId: newReadingProgressWriteId(),
      conflict: undefined,
      completed:
        current.value.completed || Boolean(resolution.progress.is_completed),
      pending: false,
      ...(receipt ? { confirmed: { key: receipt.key, raw: receipt.raw } } : {}),
    };
    const chosen = await put(owner, key, value);
    check();
    if (receipt) {
      await owner.storage.removeItem(pendingKey);
      check();
    }
    return chosen;
  });
}
/** Run before any replay. In particular, an explicit keep-remote decision is
 * not allowed to resurrect its old outbox after a partial storage failure. */
export function recoverReadingBookmarkConfirmation(
  owner: ReadingBookmarkOwner,
) {
  return transaction(owner, async (key, check) => {
    const current = await read(owner, key);
    const confirmed = current?.value.confirmed;
    check();
    const pendingKey = owner.binding.pendingKey(
      owner.identity.sourceType,
      owner.identity.sourceId,
    );
    if (
      confirmed?.key === pendingKey &&
      (await owner.storage.getItem(pendingKey)) === confirmed.raw
    ) {
      check();
      await owner.storage.removeItem(pendingKey);
      check();
    }
    return current;
  });
}
