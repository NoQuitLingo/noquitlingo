import * as Crypto from "expo-crypto";
import {
  normalizeBackendOrigin,
  readAccountRegistry,
  type AccountRegistry,
} from "@noquitlingo/shared";
import { mobileStorageAsync } from "./mmkvStorage";

type MobilePersistenceScope = {
  accountId: string | null;
  backendBaseUrl: string | null;
  scopeId: string;
};

const mobileStorageAdapter = mobileStorageAsync;

let activeScopePromise: Promise<MobilePersistenceScope> | null = null;
let activeNativePodcastSyncScopeId: string | null = null;
const nativePodcastSyncScopeTokenPromises = new Map<string, Promise<string>>();

const NATIVE_PODCAST_SYNC_SCOPE_TOKENS_KEY =
  "lumoralingo:native-podcast-sync-scope-tokens:v1";

function normalizeBackendScope(
  value: string | null | undefined,
): string | null {
  const trimmed = (value || "").trim();
  if (!trimmed) {
    return null;
  }

  try {
    return normalizeBackendOrigin(trimmed);
  } catch {
    return trimmed.replace(/\/$/, "");
  }
}

function buildScopeId(accountId: string | null, backendBaseUrl: string | null) {
  const accountSegment = encodeURIComponent(accountId || "global");
  const backendSegment = encodeURIComponent(backendBaseUrl || "default");
  return `account=${accountSegment}|backend=${backendSegment}`;
}

async function loadActiveScope(): Promise<MobilePersistenceScope> {
  try {
    const registry: AccountRegistry =
      await readAccountRegistry(mobileStorageAdapter);
    const activeAccount =
      registry.accounts.find(
        (account) => account.id === registry.activeAccountId,
      ) ?? null;
    const backendBaseUrl = normalizeBackendScope(activeAccount?.backendBaseUrl);
    return {
      accountId: registry.activeAccountId || null,
      backendBaseUrl,
      scopeId: buildScopeId(registry.activeAccountId || null, backendBaseUrl),
    };
  } catch {
    return {
      accountId: null,
      backendBaseUrl: null,
      scopeId: buildScopeId(null, null),
    };
  }
}

export function invalidateMobilePersistenceScopeCache() {
  activeScopePromise = null;
  activeNativePodcastSyncScopeId = null;
}

export async function getActiveMobilePersistenceScope() {
  activeScopePromise ??= loadActiveScope();
  return activeScopePromise;
}

function generateNativePodcastSyncScopeToken(): string {
  const token = Crypto.randomUUID?.();
  if (typeof token !== "string" || !token.trim()) {
    throw new Error(
      "Secure native podcast sync scope token generation is unavailable.",
    );
  }
  return token;
}

async function readNativePodcastSyncScopeTokenMap(): Promise<
  Record<string, string>
> {
  const raw = await mobileStorageAdapter.getItem(
    NATIVE_PODCAST_SYNC_SCOPE_TOKENS_KEY,
  );
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(parsed).filter(
        ([key, value]) => key && typeof value === "string" && value.trim(),
      ),
    ) as Record<string, string>;
  } catch {
    return {};
  }
}

export async function getOrCreateNativePodcastSyncScopeToken(
  rawScopeId: string,
) {
  const scopeId = rawScopeId.trim();
  if (!scopeId) {
    throw new Error("Native podcast sync scope token requires a raw scope id.");
  }

  const existingPromise = nativePodcastSyncScopeTokenPromises.get(scopeId);
  if (existingPromise) return existingPromise;

  const promise = (async () => {
    const before = await readNativePodcastSyncScopeTokenMap();
    if (before[scopeId]) return before[scopeId];

    const token = generateNativePodcastSyncScopeToken();
    const latest = await readNativePodcastSyncScopeTokenMap();
    if (latest[scopeId]) return latest[scopeId];

    await mobileStorageAdapter.setItem(
      NATIVE_PODCAST_SYNC_SCOPE_TOKENS_KEY,
      JSON.stringify({ ...latest, [scopeId]: token }),
    );
    const confirmed = await readNativePodcastSyncScopeTokenMap();
    const canonical = confirmed[scopeId];
    if (!canonical) {
      throw new Error(
        "Secure native podcast sync scope token was not persisted.",
      );
    }
    return canonical;
  })().finally(() => {
    nativePodcastSyncScopeTokenPromises.delete(scopeId);
  });

  nativePodcastSyncScopeTokenPromises.set(scopeId, promise);
  return promise;
}

export async function refreshActiveNativePodcastSyncScopeId() {
  const activeScope = await getActiveMobilePersistenceScope();
  activeNativePodcastSyncScopeId = await getOrCreateNativePodcastSyncScopeToken(
    activeScope.scopeId,
  );
  return activeNativePodcastSyncScopeId;
}

export function getActiveNativePodcastSyncScopeIdSync() {
  return activeNativePodcastSyncScopeId;
}

export async function resolveScopedPersistenceKey(
  baseKey: string,
  ...parts: Array<string | number>
) {
  const scope = await getActiveMobilePersistenceScope();
  return [baseKey, scope.scopeId, ...parts.map((part) => String(part))].join(
    ":",
  );
}

export async function migrateLegacyStorageKey(
  scopedKey: string,
  legacyKey: string,
) {
  if (scopedKey === legacyKey) {
    return;
  }

  const scopedValue = await mobileStorageAdapter.getItem(scopedKey);
  if (scopedValue !== null) {
    return;
  }

  const legacyValue = await mobileStorageAdapter.getItem(legacyKey);
  if (legacyValue === null) {
    return;
  }

  await mobileStorageAdapter.setItem(scopedKey, legacyValue);
  await mobileStorageAdapter.removeItem(legacyKey);
}

/** Stop/release playback before this operation. Do not create a token on erasure. */
export async function eraseNativePodcastScope(rawScope: string) {
  await nativePodcastSyncScopeTokenPromises.get(rawScope);
  const map = await readNativePodcastSyncScopeTokenMap();
  const token = map[rawScope];
  if (!token) return;
  const {
    getPendingMedia3Activity,
    ackMedia3Activity,
    getPendingMedia3PodcastProgressSnapshots,
    ackMedia3PodcastProgressSnapshots,
  } = await import("../features/podcast/media3Audio");
  for (let batch = 0; ; batch++) {
    if (batch >= 100) throw new Error("Native cleanup needs another attempt");
    const intervals = await getPendingMedia3Activity(token);
    if (!intervals.length) break;
    await ackMedia3Activity(
      token,
      intervals.map((item) => item.eventId),
    );
  }
  const rows = (await getPendingMedia3PodcastProgressSnapshots()).filter(
    (row) => row.syncScopeId === token,
  );
  const acks = rows.flatMap((row) =>
    [row.progress, row.completion].flatMap((fact) =>
      fact
        ? [
            {
              syncScopeId: token,
              episodeId: row.episodeId,
              fact: fact.fact,
              snapshotSeq: fact.snapshotSeq,
            },
          ]
        : [],
    ),
  );
  if (acks.length) {
    const results = await ackMedia3PodcastProgressSnapshots(acks);
    if (
      results.some(
        (row) => row.status !== "acked" && row.status !== "already_absent",
      )
    )
      throw new Error("Native cleanup is incomplete");
  }
  const latest = await readNativePodcastSyncScopeTokenMap();
  if (latest[rawScope] === token) {
    delete latest[rawScope];
    await mobileStorageAdapter.setItem(
      NATIVE_PODCAST_SYNC_SCOPE_TOKENS_KEY,
      JSON.stringify(latest),
    );
  }
  if (activeNativePodcastSyncScopeId === token)
    activeNativePodcastSyncScopeId = null;
}
