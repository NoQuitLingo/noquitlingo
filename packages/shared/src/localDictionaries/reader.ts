import { matchesDictionaryLanguage } from "../utils/dictionarySourceSelection";
import {
  observeDictionaryLookup,
  type DictionaryLookupOptions,
  type DictionaryLookupOwner,
  type DictionaryReader,
} from "../utils/dictionaryLookupReader";
import {
  getDictionaryFallbackWord,
  type InspectorData,
  type InspectorSourceData,
  type DictionaryMultiLookupResult,
} from "../utils/dictionaryLookupModel";
import type {
  DeviceCatalog,
  DeviceLookupResult,
  DeviceSource,
  LocalDictionaryErrorCode,
  LocalDictionaryPort,
  LocalDictionaryRequest,
} from "./types";

let sequence = 0;
export const dictionaryRequestId = () => `ld_${Date.now()}_${++sequence}`;
export const deviceSourceId = (installationId: string) =>
  `device:${installationId}`;
export class LocalDictionaryReadError extends Error {
  constructor(public readonly code: LocalDictionaryErrorCode) {
    super(code);
  }
}

/** Cancellation addresses an owned job; it never exposes a locator or offset. */
export async function requestLocalDictionary<T>(
  port: LocalDictionaryPort,
  request: LocalDictionaryRequest,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) throw new LocalDictionaryReadError("cancelled");
  const abort = () => {
    if ("requestId" in request)
      void port
        .request({ operation: "cancel", requestId: request.requestId })
        .catch(() => undefined);
  };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const response = await port.request(request);
    if (signal?.aborted) throw new LocalDictionaryReadError("cancelled");
    if (response.status !== "ok")
      throw new LocalDictionaryReadError(response.code);
    return response.data as T;
  } finally {
    signal?.removeEventListener("abort", abort);
  }
}
export const readDeviceCatalog = (
  port: LocalDictionaryPort,
  signal?: AbortSignal,
) =>
  requestLocalDictionary<DeviceCatalog>(port, { operation: "catalog" }, signal);

const initialSource = (source: DeviceSource): InspectorSourceData => ({
  sourceId: deviceSourceId(source.installationId),
  displayName: source.title,
  source: { origin: "device", installationId: source.installationId },
  revision: source.revision,
  found: false,
  entries: [],
  status: ["ready", "preparing"].includes(source.status)
    ? "pending"
    : "unavailable",
  ...(source.code ? { code: source.code } : {}),
});
const foundSource = (
  source: DeviceSource,
  result: DeviceLookupResult,
  query: string,
): InspectorSourceData => ({
  ...initialSource(source),
  revision: result.revision,
  status: result.status,
  found: result.status === "found",
  ...(result.status === "found"
    ? { body: { ...result.body, lookupQuery: query } }
    : {}),
  ...("code" in result ? { code: result.code } : {}),
});
const errorSource = (
  source: DeviceSource,
  error: unknown,
): InspectorSourceData => ({
  ...initialSource(source),
  status: "error",
  code: error instanceof LocalDictionaryReadError ? error.code : "read-failed",
});
const querySource = (
  port: LocalDictionaryPort,
  source: DeviceSource,
  word: string,
  signal: AbortSignal,
) =>
  requestLocalDictionary<DeviceLookupResult>(
    port,
    {
      operation: "lookup",
      installationId: source.installationId,
      query: word.trim().replace(/\s+/g, " "),
      offset: 0,
      requestId: dictionaryRequestId(),
    },
    signal,
  );

/** One profile-local catalog, separate remote observer/lease. No device ID or
 * definition can reach the existing remote reader. Online sources follow account
 * selection independently of the native catalog. */
export function createLinkedDictionaryReader(
  port: LocalDictionaryPort,
  remote: DictionaryReader,
): DictionaryReader {
  const reader: DictionaryReader = {
    preservesCase: true,
    // These compatibility operations are device-only. The composed observer
    // dispatches online reads through the existing remote owner, independently.
    sources: async ({ signal, learningLanguage }) => {
      const catalog = await readDeviceCatalog(port, signal);
      return {
        data: {
          items: catalog.sources
            .filter(
              (s) =>
                s.enabled &&
                matchesDictionaryLanguage(s.headwordLanguage, learningLanguage),
            )
            .map((s) => ({
              source_id: deviceSourceId(s.installationId),
              display_name: s.title,
              headword_language: s.headwordLanguage ?? "en",
              status: s.status,
              capabilities: ["entry"],
              format: "mdict",
            })),
          runtime: { state: "ready" },
        },
      };
    },
    lookup: async (word, ids, { signal, learningLanguage }) => {
      const catalog = await readDeviceCatalog(port, signal);
      const sources = catalog.sources.filter(
        (s) =>
          s.enabled &&
          matchesDictionaryLanguage(s.headwordLanguage, learningLanguage) &&
          ids.includes(deviceSourceId(s.installationId)),
      );
      const results = new Array<DeviceLookupResult>(sources.length);
      let cursor = 0;
      await Promise.all(
        Array.from({ length: Math.min(2, sources.length) }, async () => {
          while (cursor < sources.length) {
            const index = cursor++;
            results[index] = await querySource(
              port,
              sources[index],
              word,
              signal,
            );
          }
        }),
      );
      return {
        data: {
          word,
          found: results.some((r) => r.status === "found"),
          results,
        } as DictionaryMultiLookupResult,
      };
    },
    // A device profile remains readable with no remote auth/cache scope.
    getScope: () => `device-profile:${remote.getScope?.() ?? "offline"}`,
    subscribe: (listener) =>
      remote.subscribe?.((event) => {
        if (event === "scope") listener("scope");
      }) ?? (() => undefined),
    observe: (options) => observeLinkedDictionary(port, remote, options),
  };
  return reader;
}

function observeLinkedDictionary(
  port: LocalDictionaryPort,
  remote: DictionaryReader,
  options: DictionaryLookupOptions,
): DictionaryLookupOwner {
  const word = options.word.trim().replace(/\s+/g, " ");
  const keyWord = options.keyWord?.trim().replace(/\s+/g, " ");
  const fallback = options.exactQuery
    ? undefined
    : keyWord && keyWord !== word
      ? keyWord
      : (options.learningLanguage ?? "en") === "en" && word.includes(" ")
        ? getDictionaryFallbackWord(word)
        : undefined;
  const terms = fallback && fallback !== word ? [word, fallback] : [word];
  type Slot = {
    source: DeviceSource;
    controller: AbortController;
    data: InspectorSourceData;
    signature: string;
  };
  const slots = new Map<string, Slot>();
  let alive = true;
  let catalog: DeviceCatalog | undefined;
  let catalogPending = true;
  let catalogKnown = false;
  let remoteData: InspectorData | null = null;
  let remotePending = false;
  let remoteOwner: DictionaryLookupOwner | undefined;
  let remoteIdentity: string | undefined;
  let reloading = false;
  let dirty = false;
  const scope = remote.getScope?.();
  const catalogController = new AbortController();
  const publish = () => {
    if (!alive) return;
    const local = (catalog?.sources ?? [])
      .filter((s) => s.enabled)
      .sort((a, b) => a.order - b.order)
      .map((s) => slots.get(s.installationId)?.data ?? initialSource(s));
    const online = (remoteData?.sources ?? []).map((s) => ({
      ...s,
      source: {
        origin: "remote" as const,
        backendScope: scope ?? "online",
        sourceId: s.sourceId,
      },
    }));
    const sources = [...local, ...online];
    const lookupOwnership = local.some((s) => s.found)
      ? "device"
      : catalogKnown &&
          local.every((s) => s.status === "not-found") &&
          online.some((s) => s.found)
        ? "remote"
        : undefined;
    options.onChange({
      data: {
        word: options.word,
        sources,
        found: sources.some((s) => s.found),
        lookupOwnership,
        ...(remoteData?.refreshFailed ? { refreshFailed: true } : {}),
        ...(!sources.length && !catalogPending
          ? {
              dictionaryState: "unavailable" as const,
              dictionaryReason:
                remoteData?.dictionaryReason ?? ("missing_resource" as const),
            }
          : {}),
      },
      pending:
        catalogPending ||
        remotePending ||
        local.some((s) => s.status === "pending"),
    });
  };
  const syncRemote = () => {
    const ids = options.sourceIds?.filter((id) => !id.startsWith("device:"));
    const allowed =
      (ids === undefined || ids.length > 0) &&
      (!remote.getScope || Boolean(remote.getScope()));
    const identity = JSON.stringify([allowed, ids]);
    if (remoteIdentity === identity) return;
    remoteIdentity = identity;
    remoteOwner?.dispose();
    remoteOwner = undefined;
    remoteData = null;
    remotePending = allowed;
    if (allowed)
      remoteOwner = observeDictionaryLookup({
        ...options,
        reader: remote,
        word: options.word.toLowerCase(),
        keyWord: options.keyWord?.toLowerCase(),
        sourceIds: ids,
        onChange: (state) => {
          if (!alive) return;
          remoteData = state.data;
          remotePending = state.pending;
          publish();
        },
        onScopeRetired: retire,
      });
  };
  let running = 0;
  const queue: Slot[] = [];
  const drain = () => {
    while (alive && running < 2 && queue.length) {
      const slot = queue.shift()!;
      const current = () =>
        alive &&
        !slot.controller.signal.aborted &&
        slots.get(slot.source.installationId) === slot;
      if (!current()) continue;
      running++;
      void (async () => {
        for (let index = 0; index < terms.length; index++) {
          const result = await querySource(
            port,
            slot.source,
            terms[index],
            slot.controller.signal,
          );
          if (!current()) return;
          // Fence both attempts against changed files before admitting a result.
          if (result.revision !== slot.source.revision)
            throw new LocalDictionaryReadError("source-changed");
          // Keep this source pending until its local word fallback settles.
          if (result.status !== "not-found" || index === terms.length - 1) {
            slot.data = foundSource(slot.source, result, terms[index]);
            return;
          }
        }
      })()
        .catch((error) => {
          if (current()) slot.data = errorSource(slot.source, error);
        })
        .finally(() => {
          running--;
          publish();
          drain();
        });
    }
  };
  const accept = (next: DeviceCatalog) => {
    catalog = {
      ...next,
      sources: next.sources.filter((source) =>
        matchesDictionaryLanguage(
          source.headwordLanguage,
          options.learningLanguage,
        ),
      ),
    };
    catalogPending = false;
    catalogKnown = !dirty;
    const enabled = catalog.sources
      .filter((s) => s.enabled)
      .sort((a, b) => a.order - b.order);
    const ids = new Set(enabled.map((s) => s.installationId));
    for (const [id, slot] of slots)
      if (!ids.has(id)) {
        slot.controller.abort();
        slots.delete(id);
      }
    for (const source of enabled) {
      const signature = JSON.stringify([
        source.revision,
        source.status,
        source.code,
      ]);
      const old = slots.get(source.installationId);
      if (old?.signature === signature) {
        old.source = source;
        old.data.displayName = source.title;
        continue;
      }
      old?.controller.abort();
      const slot: Slot = {
        source,
        signature,
        controller: new AbortController(),
        data: initialSource(source),
      };
      slots.set(source.installationId, slot);
      if (source.status === "ready") queue.push(slot);
    }
    // A requested entry's source gets a slot first. Keep display order intact
    // and deliver it immediately; another slow dictionary must not hold it up.
    queue.sort(
      (a, b) =>
        Number(
          deviceSourceId(b.source.installationId) === options.preferredSourceId,
        ) -
        Number(
          deviceSourceId(a.source.installationId) === options.preferredSourceId,
        ),
    );
    syncRemote();
    publish();
    drain();
  };
  const reload = () => {
    if (!alive) return;
    if (catalogKnown) {
      catalogKnown = false;
      publish();
    }
    if (reloading) {
      dirty = true;
      return;
    }
    reloading = true;
    void readDeviceCatalog(port, catalogController.signal)
      .then((next) => {
        if (alive) accept(next);
      })
      .catch(() => {
        if (alive) {
          catalogPending = false;
          publish();
        }
      })
      .finally(() => {
        reloading = false;
        if (dirty) {
          dirty = false;
          reload();
        }
      });
  };
  function dispose() {
    if (!alive) return;
    alive = false;
    catalogController.abort();
    remoteOwner?.dispose();
    for (const slot of slots.values()) slot.controller.abort();
    slots.clear();
    queue.length = 0;
    unsubscribe();
    unsubscribeScope();
  }
  function retire() {
    if (!alive) return;
    dispose();
    options.onChange({ data: null, pending: false });
    options.onScopeRetired();
  }
  const unsubscribe = port.subscribe(reload);
  const unsubscribeScope =
    remote.subscribe?.((event) => {
      if (event === "scope") retire();
    }) ?? (() => undefined);
  syncRemote();
  publish();
  reload();
  return {
    dispose,
    retry() {
      for (const slot of slots.values()) slot.controller.abort();
      slots.clear();
      queue.length = 0;
      remoteOwner?.retry();
      reload();
    },
  };
}
