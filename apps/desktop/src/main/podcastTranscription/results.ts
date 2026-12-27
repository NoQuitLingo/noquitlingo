import { createHash, randomUUID } from "node:crypto";
import type {
  LocalRecord,
  LocalValue,
} from "@noquitlingo/shared/local-data/sqlite";
import type { DesktopLocalDataStore } from "../localDataStore";
import type { PrivatePodcastTranscript } from "../../shared/podcastTranscription";
import type { modelCatalog, ModelId } from "./models";

const collection = "generated-results";
const identity = (episode: number) => `podcast:device:v1:${episode}`;
const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");
type Version = {
  revision: string;
  parts: number;
  digest: string;
  model: ModelId;
  sourceRevision: string;
  conversionRevision: string;
  helperVersion: string;
  dependencies?: Record<string, string>;
};
type Manifest = Record<string, Version>;
type Store = Pick<DesktopLocalDataStore, "query" | "apply">;

function record(id: string, revision: string, value: LocalValue): LocalRecord {
  return {
    collection,
    id,
    revision,
    value,
    parent: "podcast:device:v1",
    order: "",
    search: "",
  };
}

// One small manifest per episode lets a list skip hashing every downloaded file.
// A different ad insertion creates another entry, never a match by URL or ID.
export async function manifests(
  store: Store,
  scope: string,
  episodes: number[],
) {
  const ids = episodes.map(identity);
  const page = await store.query(scope, { collection, ids, limit: ids.length });
  return new Map(page.records.map((row) => [row.id, row]));
}

export function versionFor(
  rows: Map<string, LocalRecord>,
  episode: number,
  sha: string,
) {
  const version = (
    rows.get(identity(episode))?.value as Manifest | undefined
  )?.[sha];
  if (
    !version ||
    !Number.isInteger(version.parts) ||
    version.parts < 1 ||
    version.parts > 64 ||
    typeof version.revision !== "string" ||
    !version.revision.startsWith("device:")
  )
    return null;
  return version;
}

export function hasResult(rows: Map<string, LocalRecord>, episode: number) {
  return rows.has(identity(episode));
}

function partIds(episode: number, sha: string, count: number) {
  return Array.from(
    { length: count },
    (_, i) => `${identity(episode)}:${sha}:${i}`,
  );
}

export async function readResult(
  store: Store,
  scope: string,
  episode: number,
  sha: string,
  updatedAt: string,
  version: Version,
): Promise<PrivatePodcastTranscript | null> {
  const ids = partIds(episode, sha, version.parts);
  const { records } = await store.query(scope, {
    collection,
    ids,
    limit: ids.length,
  });
  if (
    records.length !== ids.length ||
    records.some(
      (r) => r.revision !== version.revision || typeof r.value !== "string",
    )
  )
    return null;
  const chunks = new Map(records.map((r) => [r.id, r.value]));
  const raw = ids.map((id) => chunks.get(id)).join("");
  if (digest(raw) !== version.digest) return null;
  const { text, segments, durationMs } = JSON.parse(raw);
  return {
    text,
    segments,
    durationMs,
    revision: version.revision,
    audioSha256: sha,
    updatedAt,
  };
}

// Local data enforces 1 MiB per record and 8 MiB per transaction. All pieces
// and the index change in one transaction. An oversized result fails closed.
export async function replaceResult(
  store: Store,
  scope: string,
  generation: number,
  episode: number,
  sha: string,
  replacement: {
    model: (typeof modelCatalog)[ModelId];
    transcript: Pick<
      PrivatePodcastTranscript,
      "text" | "segments" | "durationMs"
    >;
  } | null,
  checkCurrent: () => void,
) {
  const id = identity(episode);
  const rows = await manifests(store, scope, [episode]);
  const previous = rows.get(id);
  const old = versionFor(rows, episode, sha);
  if (!replacement && !old) return;
  const versions: Manifest = { ...(previous?.value as Manifest) };
  delete versions[sha];
  const upserts: LocalRecord[] = [];
  const revision = `device:${randomUUID()}`;
  if (replacement) {
    const { model, transcript } = replacement;
    const raw = JSON.stringify(transcript);
    const size = 192 * 1024;
    const parts = Math.ceil(raw.length / size);
    if (parts > 64) throw new Error("Transcript exceeds storage limit");
    versions[sha] = {
      revision,
      parts,
      digest: digest(raw),
      model: model.id,
      sourceRevision: model.sourceRevision,
      conversionRevision: model.conversionRevision,
      helperVersion: model.helperVersion,
      dependencies: Object.fromEntries(
        Object.entries(model.dependencies).map(([role, file]) => [
          role,
          file.sha256,
        ]),
      ),
    };
    partIds(episode, sha, parts).forEach((part, i) => {
      upserts.push(record(part, revision, raw.slice(i * size, (i + 1) * size)));
    });
  }
  const removals = partIds(episode, sha, old?.parts ?? 0).slice(upserts.length);
  if (Object.keys(versions).length)
    upserts.push(record(id, revision, versions));
  else removals.push(id);
  checkCurrent();
  const outcome = await store.apply(scope, generation, {
    origin: "local",
    upserts,
    removals: removals.map((id) => ({ collection, id })),
    ...(previous && {
      ifRecord: { collection, id, revision: previous.revision },
    }),
  });
  if (outcome.status !== "committed")
    throw new Error("Transcript owner changed");
}
