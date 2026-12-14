import { runWithRequestDeadline } from "@lumoralingo/api";
import {
  DEFAULT_LEARNING_LANGUAGE,
  isLearningLanguage,
  type LearningLanguage,
} from "@lumoralingo/language-core";
import { focusManager, onlineManager } from "@tanstack/react-query";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import { CacheReadError } from "../clientCache/errors";
import { CLIENT_CACHE_LIMITS } from "../clientCache/policies";
import { getLocalDataRuntime, readLocalResource } from "../localData/runtime";
import { snapshotLocalResource } from "../localData/snapshot";
import {
  dictionaryLookupResource,
  dictionarySourcesResource,
} from "../clientCache/resources/dictionary";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import type { CacheReadResult } from "../clientCache/types";
import {
  getDictionaryFallbackWord,
  mergePhraseAndKeywordInspectorData,
  resolveDictionaryLookupConfig,
  toInspectorSourceData,
  type DictionaryLookupClient,
  type DictionaryMultiLookupResult,
  type DictionarySourceListResult,
  type InspectorData,
} from "./dictionaryLookupModel";

export interface DictionarySnapshot<T> {
  data: T;
  displayUntil?: number;
  refreshFailed?: boolean;
}
export interface DictionaryReadOptions<T> {
  learningLanguage?: LearningLanguage;
  signal: AbortSignal;
  force: boolean;
  onCached: (snapshot: DictionarySnapshot<T>) => void;
}
type Snapshot<T> = DictionarySnapshot<T>;
type ReadOptions<T> = DictionaryReadOptions<T>;
export interface DictionaryReader {
  /** A composed reader owns independent source leases and progressive publication. */
  observe?: (options: DictionaryLookupOptions) => DictionaryLookupOwner;
  preservesCase?: boolean;
  sources(
    options: ReadOptions<DictionarySourceListResult>,
  ): Promise<Snapshot<DictionarySourceListResult>>;
  lookup(
    word: string,
    sourceIds: string[],
    options: ReadOptions<DictionaryMultiLookupResult>,
  ): Promise<Snapshot<DictionaryMultiLookupResult>>;
  getScope?: () => string | null;
  subscribe?: (
    listener: (event: "scope" | "denied" | "invalidate") => void,
  ) => () => void;
}

/** Explicit custom/online transport compatibility, not an anonymous cache scope. */
export function createDictionaryReader(
  client: DictionaryLookupClient,
): DictionaryReader {
  return {
    sources: async ({ signal, learningLanguage }) => ({
      data: await runWithRequestDeadline(
        () =>
          learningLanguage && learningLanguage !== "en"
            ? client.listSources({ learningLanguage })
            : client.listSources(),
        15_000,
        signal,
      ),
    }),
    lookup: async (word, ids, { signal, learningLanguage }) => ({
      data: await runWithRequestDeadline(
        () =>
          learningLanguage && learningLanguage !== "en"
            ? client.lookupSources(word, ids, { learningLanguage })
            : client.lookupSources(word, ids),
        15_000,
        signal,
      ),
    }),
  };
}

export function createCachedDictionaryReader(
  cache: ClientReadCache,
  request: NavigationRequest,
): DictionaryReader {
  const snapshot = <T>(result: CacheReadResult<T>): Snapshot<T> => ({
    data: result.data,
    displayUntil: result.retained
      ? undefined
      : result.updatedAt + CLIENT_CACHE_LIMITS.domains.dictionary.displayMs,
    refreshFailed: result.refreshFailed,
  });
  return {
    getScope: () => cache.getScope(),
    subscribe: (listener) =>
      cache.subscribe((change) => {
        if (change.kind === "scope") listener("scope");
        else if (
          change.scope === cache.getScope() &&
          (!change.domains || change.domains.includes("dictionary"))
        )
          listener(change.kind === "denied" ? "denied" : "invalidate");
      }),
    sources: async (options) => {
      const runtime = getLocalDataRuntime(cache);
      if (runtime) {
        const data = await readLocalResource(
          runtime,
          snapshotLocalResource(
            "saved-results",
            dictionarySourcesResource(request, options.learningLanguage),
          ),
          { signal: options.signal, refresh: options.force },
        );
        const saved = { data };
        options.onCached(saved);
        return saved;
      }
      return snapshot(
        await cache.read(
          dictionarySourcesResource(request, options.learningLanguage),
          {
            ...options,
            onCached: (result) => options.onCached(snapshot(result)),
          },
        ),
      );
    },
    lookup: async (word, ids, options) =>
      snapshot(
        await cache.read(
          dictionaryLookupResource(
            request,
            word,
            ids,
            options.learningLanguage,
          ),
          {
            ...options,
            onCached: (result) => options.onCached(snapshot(result)),
          },
        ),
      ),
  };
}

export interface DictionaryLookupState {
  data: InspectorData | null;
  pending: boolean;
}

/** One visible lookup owner. The cache owns persistence, this owner only joins
 * source configuration + phrase/keyword reads. Logging and AI stay outside it. */
export interface DictionaryLookupOptions {
  /** Omitted for context-free English lookups; null is an unsupported material. */
  learningLanguage?: string | null;
  reader: DictionaryReader;
  word: string;
  keyWord?: string;
  /** Standalone lookup must not replace an expression with one keyword. */
  exactQuery?: boolean;
  /** Session-only entrypoints never replay a query on focus/reconnection. */
  refreshOnLifecycle?: boolean;
  /** Undefined is unset/default; [] is an intentional empty selection. */
  sourceIds?: string[];
  /** Prioritize a requested local tab without changing configured tab order. */
  preferredSourceId?: string;
  explanationLocale?: string;
  onChange: (state: DictionaryLookupState) => void;
  onScopeRetired: () => void;
}
export interface DictionaryLookupOwner {
  retry(): void;
  dispose(): void;
}
export function unsupportedDictionaryLookup(
  options: DictionaryLookupOptions,
): DictionaryLookupOwner {
  options.onChange({
    data: {
      word: options.word,
      found: false,
      sources: [],
      dictionaryState: "unavailable",
      dictionaryReason: "unsupported_language",
    },
    pending: false,
  });
  return { retry() {}, dispose() {} };
}

export function observeDictionaryLookup(
  options: DictionaryLookupOptions,
): DictionaryLookupOwner {
  const { learningLanguage: requested = DEFAULT_LEARNING_LANGUAGE } = options;
  if (!isLearningLanguage(requested))
    return unsupportedDictionaryLookup(options);
  const learningLanguage = requested;
  if (options.reader.observe) return options.reader.observe(options);
  const { reader, word } = options;
  const scope = reader.getScope?.();
  let alive = true;
  let denied = false;
  let retired = false;
  let controller: AbortController | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let visible: InspectorData | null = null;
  let lastConfigIdentity: string | undefined;
  let lastLifecycleRefresh = 0;
  const current = () =>
    alive &&
    !retired &&
    (!reader.getScope || (Boolean(scope) && reader.getScope() === scope));
  const unavailable = (): InspectorData => ({
    word,
    sources: [],
    found: false,
    dictionaryState: "unavailable",
    dictionaryReason: "temporarily_unavailable",
  });
  const emit = (data: InspectorData | null, pending: boolean) => {
    if (!alive || retired) return;
    visible = data;
    options.onChange({ data, pending });
  };
  const clearExpiry = () => {
    if (expiry) clearTimeout(expiry);
    expiry = undefined;
  };
  const retire = () => {
    if (!alive || retired) return;
    controller?.abort();
    clearExpiry();
    emit(null, false);
    retired = true;
    options.onScopeRetired();
  };

  function refresh(force = false) {
    if (!current()) {
      retire();
      return;
    }
    if (denied && !force) return;
    if (force) denied = false;
    controller?.abort();
    const active = new AbortController();
    controller = active;
    const valid = () =>
      current() && !active.signal.aborted && controller === active;
    // Keep the existing display timer during a held refresh; a new request does
    // not extend the last response's absolute lease.
    emit(visible, true);
    let configIdentity: string | undefined;
    let termController: AbortController | undefined;
    let sourceSnapshot: Snapshot<DictionarySourceListResult> | undefined;
    let sourcesPending = true;
    let publishTerms: (() => void) | undefined;
    active.signal.addEventListener("abort", () => termController?.abort(), {
      once: true,
    });
    const scheduleExpiry = (until: number) => {
      clearExpiry();
      if (!Number.isFinite(until)) return;
      expiry = setTimeout(
        () => {
          if (!current()) return;
          emit(unavailable(), false);
          refresh(false);
        },
        Math.max(0, until - Date.now()),
      );
    };
    const acceptSources = (snapshot: Snapshot<DictionarySourceListResult>) => {
      if (!valid()) return;
      sourceSnapshot = snapshot;
      const config = resolveDictionaryLookupConfig(
        snapshot.data,
        options.sourceIds,
        learningLanguage,
      );
      const identity = JSON.stringify([snapshot.data, config.sourceIds]);
      if (configIdentity === identity) {
        publishTerms?.();
        return;
      }
      configIdentity = identity;
      if (lastConfigIdentity !== undefined && lastConfigIdentity !== identity) {
        clearExpiry();
        emit(null, true);
      }
      lastConfigIdentity = identity;
      termController?.abort();
      const terms = new AbortController();
      termController = terms;
      const termValid = () => valid() && !terms.signal.aborted;
      if (config.skipLookup) {
        publishTerms = () => {
          emit(
            {
              word,
              sources: [],
              found: false,
              dictionaryReason: config.dictionaryReason,
              ...(config.dictionaryState !== "ready"
                ? { dictionaryState: config.dictionaryState }
                : {}),
            },
            sourcesPending,
          );
          scheduleExpiry(sourceSnapshot?.displayUntil ?? Infinity);
        };
        publishTerms();
        return;
      }
      const sourceOrder = new Map(
        config.sourceIds.map((id, index) => [id, index]),
      );
      const keyWord =
        !options.exactQuery && options.keyWord && options.keyWord !== word
          ? options.keyWord
          : undefined;
      type Term = { snapshot?: Snapshot<InspectorData>; pending: boolean };
      const slots = new Map<string, Term>();
      let fallback: string | undefined;
      const publish = () => {
        if (!termValid()) return;
        const main = slots.get(word)?.snapshot;
        const extra = slots.get(keyWord ?? fallback ?? "")?.snapshot;
        if (!main || (!main.data.found && (keyWord || fallback) && !extra))
          return;
        const data = extra
          ? mergePhraseAndKeywordInspectorData(main.data, extra.data)
          : main.data;
        const snapshots = [sourceSnapshot, main, extra].filter(
          (item) => item !== undefined,
        );
        const until = Math.min(
          ...snapshots.map((item) => item?.displayUntil ?? Infinity),
        );
        if (until <= Date.now()) return;
        emit(
          {
            ...data,
            ...(snapshots.some((item) => item?.refreshFailed)
              ? { refreshFailed: true }
              : {}),
          },
          sourcesPending || [...slots.values()].some((slot) => slot.pending),
        );
        scheduleExpiry(until);
      };
      publishTerms = publish;
      const startTerm = (term: string) => {
        if (slots.has(term)) return;
        const slot: Term = { pending: true };
        slots.set(term, slot);
        const accept = (snapshot: Snapshot<DictionaryMultiLookupResult>) => {
          if (!termValid()) return;
          // Cache identity is an unordered source set. Apply the user's order
          // to this display projection, never to the shared retained response.
          const sources = (snapshot.data.results ?? [])
            .filter((lookup: any) => sourceOrder.has(lookup?.source_id))
            .map((lookup: any) =>
              toInspectorSourceData(
                lookup,
                config.sourceMetaById.get(lookup?.source_id),
                options.explanationLocale,
              ),
            )
            .sort(
              (left, right) =>
                (sourceOrder.get(left.sourceId) ?? sourceOrder.size) -
                (sourceOrder.get(right.sourceId) ?? sourceOrder.size),
            );
          slot.snapshot = {
            ...snapshot,
            data: {
              word: term,
              sources,
              found: sources.some((source) => source.found),
            },
          };
          if (
            term === word &&
            !keyWord &&
            !slot.snapshot.data.found &&
            learningLanguage === "en" &&
            word.includes(" ") &&
            !options.exactQuery &&
            !fallback
          ) {
            fallback = getDictionaryFallbackWord(word);
            if (fallback && fallback !== word) startTerm(fallback);
            else fallback = undefined;
          }
          publish();
        };
        void reader
          .lookup(term, config.sourceIds, {
            signal: terms.signal,
            learningLanguage,
            force,
            onCached: accept,
          })
          .then((snapshot) => {
            if (!termValid()) return;
            slot.pending = false;
            accept(snapshot);
          })
          .catch((error) => {
            if (!termValid()) return;
            slot.pending = false;
            if (
              error instanceof CacheReadError &&
              ["unauthorized", "forbidden", "not-found"].includes(error.code)
            ) {
              deny();
              return;
            }
            slot.snapshot ??= { data: { ...unavailable(), word: term } };
            slot.snapshot.refreshFailed = true;
            publish();
          });
      };
      startTerm(word);
      if (keyWord) startTerm(keyWord);
    };
    void reader
      .sources({
        signal: active.signal,
        learningLanguage,
        force,
        onCached: acceptSources,
      })
      .then((snapshot) => {
        if (!valid()) return;
        sourcesPending = false;
        acceptSources(snapshot);
      })
      .catch((error) => {
        if (!valid()) return;
        sourcesPending = false;
        if (
          error instanceof CacheReadError &&
          ["unauthorized", "forbidden", "not-found"].includes(error.code)
        ) {
          deny();
          return;
        }
        if (sourceSnapshot) {
          sourceSnapshot.refreshFailed = true;
          publishTerms?.();
        } else
          emit(
            visible?.found
              ? { ...visible, refreshFailed: true }
              : unavailable(),
            false,
          );
      });
  }
  function deny() {
    denied = true;
    controller?.abort();
    clearExpiry();
    emit(unavailable(), false);
  }
  const unsubscribe = reader.subscribe?.((event) => {
    if (event === "scope") retire();
    else if (event === "denied") deny();
    else if (!denied) {
      clearExpiry();
      emit(null, true);
      refresh();
    }
  });
  const lifecycleRefresh = () => {
    if (
      !focusManager.isFocused() ||
      !onlineManager.isOnline() ||
      Date.now() - lastLifecycleRefresh < 30_000
    )
      return;
    lastLifecycleRefresh = Date.now();
    refresh();
  };
  const unsubscribeFocus =
    options.refreshOnLifecycle === false
      ? undefined
      : focusManager.subscribe((focused) => {
          if (focused) lifecycleRefresh();
        });
  const unsubscribeOnline =
    options.refreshOnLifecycle === false
      ? undefined
      : onlineManager.subscribe((online) => {
          if (online) lifecycleRefresh();
        });
  refresh();
  return {
    retry: () => refresh(true),
    dispose() {
      alive = false;
      controller?.abort();
      clearExpiry();
      unsubscribe?.();
      unsubscribeFocus?.();
      unsubscribeOnline?.();
    },
  };
}
