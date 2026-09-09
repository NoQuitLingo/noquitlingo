import type { ContentProgressResponse } from "@lumoralingo/api";
import type { ReadingProgressBinding } from "./readingProgressBinding";
import {
  parseReadingProgressSnapshot,
  withReadingProgressStore,
  type ReadingProgressSnapshot,
  type ReadingProgressStorage,
} from "./readingProgressOutbox";

const prefix = (binding: ReadingProgressBinding) =>
  binding.pendingPrefix.replace(
    "content-progress-pending",
    "content-progress-confirmed",
  );
const keyFor = (
  binding: ReadingProgressBinding,
  sourceType: string,
  sourceId: string,
) =>
  `${prefix(binding)}${encodeURIComponent(sourceType)}:${encodeURIComponent(sourceId)}`;

type Confirmation = {
  version: 1 | 2;
  decision?: "remote";
  sourceType: "epub" | "plain_text";
  sourceId: string;
  winnerKey: string;
  members: { key: string; raw: string }[];
};

/** A confirmation is business data, independent of the disposable cache and of
 * the winner's replaceable pending slot. It survives partial alias cleanup. */
function decode(
  binding: ReadingProgressBinding,
  key: string,
  raw: string,
): { value: Confirmation; members: ReadingProgressSnapshot[] } {
  const value = JSON.parse(raw) as Confirmation;
  if (
    !value ||
    !(
      (value.version === 1 && value.decision === undefined) ||
      (value.version === 2 && value.decision === "remote")
    ) ||
    !["epub", "plain_text"].includes(value.sourceType) ||
    typeof value.sourceId !== "string" ||
    !value.sourceId ||
    key !== keyFor(binding, value.sourceType, value.sourceId) ||
    !Array.isArray(value.members) ||
    !value.members.length
  )
    throw new Error("Invalid reading progress confirmation");
  const unique = new Set<string>();
  const members = value.members.map((member) => {
    if (
      !member ||
      typeof member.key !== "string" ||
      typeof member.raw !== "string"
    )
      throw new Error("Invalid reading progress confirmation");
    const parts = member.key.slice(binding.pendingPrefix.length).split(":");
    const sourceId = parts.length === 2 ? decodeURIComponent(parts[1]) : "";
    const receipt = parseReadingProgressSnapshot(
      member.key,
      member.raw,
      value.sourceType,
      sourceId,
    );
    if (
      !sourceId ||
      !receipt ||
      unique.has(member.key) ||
      member.key !== binding.pendingKey(value.sourceType, sourceId) ||
      receipt.request.anchor.kind !== "sentence"
    )
      throw new Error("Invalid reading progress confirmation");
    unique.add(member.key);
    return receipt;
  });
  const winner = members.find((member) => member.key === value.winnerKey);
  if (
    !winner ||
    (value.version === 1 &&
      (!winner.replayBasis || winner.replayBasis.source_id !== value.sourceId))
  )
    throw new Error("Invalid reading progress confirmation");
  return { value, members };
}

/** An explicit "keep server progress" decision clears only these captured
 * intents. Persist the decision before any deletion so a crash cannot revive
 * an older alias. The caller has freshly resolved and checked this target. */
export function keepRemoteReadingProgress({
  storage,
  binding,
  sourceType,
  sourceId,
  members,
  signal,
}: {
  storage: ReadingProgressStorage;
  binding: ReadingProgressBinding;
  sourceType: "epub" | "plain_text";
  sourceId: string;
  members: ReadingProgressSnapshot[];
  signal: AbortSignal;
}): Promise<void> {
  return withReadingProgressStore(storage, binding, signal, async (check) => {
    const key = keyFor(binding, sourceType, sourceId);
    const raw = JSON.stringify({
      version: 2,
      decision: "remote",
      sourceType,
      sourceId,
      winnerKey: members[0]?.key,
      members: members.map(({ key, raw }) => ({ key, raw })),
    } satisfies Confirmation);
    decode(binding, key, raw);
    for (const member of members) {
      if ((await storage.getItem(member.key)) !== member.raw)
        throw new Error("Reading progress choice superseded");
      check();
    }
    const previous = await storage.getItem(key);
    check();
    if (previous !== null)
      throw new Error("Reading progress confirmation recovery required");
    await storage.setItem(key, raw);
    check();
    await clean(storage, binding, key, raw, check);
  });
}

async function clean(
  storage: ReadingProgressStorage,
  binding: ReadingProgressBinding,
  key: string,
  raw: string,
  check: () => void,
): Promise<void> {
  // Validate the entire journal before deleting even its first member.
  const { members, value } = decode(binding, key, raw);
  // Keeping the winner last is useful for diagnostics; crash safety comes from
  // the durable confirmation, including when another view replaces the winner.
  members.sort(
    (a, b) =>
      Number(a.key === value.winnerKey) - Number(b.key === value.winnerKey),
  );
  for (const member of members) {
    check();
    if (storage.removeReadingProgressIfEqual)
      await storage.removeReadingProgressIfEqual(member.key, member.raw);
    else if ((await storage.getItem(member.key)) === member.raw) {
      check();
      await storage.removeItem(member.key);
    }
    check();
  }
  if ((await storage.getItem(key)) !== raw)
    throw new Error("Reading progress confirmation changed");
  check();
  await storage.removeItem(key);
  check();
}

/** Called only after the conditional transport's exact mapped ACK validation.
 * Publish one durable record first. No transaction spans the preceding HTTP. */
export function confirmReadingProgressGroup({
  storage,
  binding,
  winner,
  members,
  response,
  signal,
}: {
  storage: ReadingProgressStorage;
  binding: ReadingProgressBinding;
  winner: ReadingProgressSnapshot;
  members: ReadingProgressSnapshot[];
  response: ContentProgressResponse;
  signal: AbortSignal;
}): Promise<void> {
  return withReadingProgressStore(storage, binding, signal, async (check) => {
    const basis = winner.replayBasis;
    const sourceType = winner.request.source_type;
    if (
      (sourceType !== "epub" && sourceType !== "plain_text") ||
      !basis ||
      response.source_type !== winner.request.source_type ||
      response.source_id !== basis.source_id ||
      response.anchor?.kind !== basis.anchor.kind ||
      response.anchor.index !== basis.anchor.index ||
      !members.some(
        (member) => member.key === winner.key && member.raw === winner.raw,
      )
    )
      throw new Error("Reading replay acknowledgement mismatch");
    const key = keyFor(binding, winner.request.source_type, basis.source_id);
    const raw = JSON.stringify({
      version: 1,
      sourceType,
      sourceId: basis.source_id,
      winnerKey: winner.key,
      members: members.map(({ key, raw }) => ({ key, raw })),
    } satisfies Confirmation);
    decode(binding, key, raw);
    // Another confirmed group must be recovered, never overwritten. Identical
    // concurrent ACKs may share the same cleanup journal.
    const previous = await storage.getItem(key);
    check();
    if (previous !== null && previous !== raw)
      throw new Error("Reading progress confirmation recovery required");
    if (previous === null) await storage.setItem(key, raw);
    check();
    await clean(storage, binding, key, raw, check);
  });
}

/** Recover all scoped confirmations before selecting any pending winner. A
 * missing enumerator or malformed journal is not an empty/acknowledged outbox. */
export async function recoverReadingProgressConfirmations(
  storage: ReadingProgressStorage,
  binding: ReadingProgressBinding,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted || !binding.isCurrent())
    throw new Error("Reading progress replay retired");
  if (!storage.readReadingProgressKeys)
    throw new Error("Reading progress enumeration unavailable");
  const keys = await storage.readReadingProgressKeys();
  for (const key of [...new Set(keys)]
    .filter((key) => key.startsWith(prefix(binding)))
    .sort()) {
    await withReadingProgressStore(storage, binding, signal, async (check) => {
      const raw = await storage.getItem(key);
      check();
      if (raw !== null) await clean(storage, binding, key, raw, check);
    });
  }
  if (signal.aborted || !binding.isCurrent())
    throw new Error("Reading progress replay retired");
}
