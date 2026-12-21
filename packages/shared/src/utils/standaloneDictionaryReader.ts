import {
  DEFAULT_LEARNING_LANGUAGE,
  isLearningLanguage,
} from "@lumoralingo/language-core";
import { unsupportedDictionaryLookup } from "./dictionaryLookupReader";
import type {
  DictionaryLookupOptions,
  DictionaryLookupOwner,
} from "./dictionaryLookupReader";
import {
  resolveDictionaryLookupConfig,
  toInspectorSourceData,
  type InspectorData,
  type InspectorSourceData,
} from "./dictionaryLookupModel";

/** Exact, session-only online reads. Each source settles independently; the
 * supplied transport must not persist responses. No fallback/focus/reconnect. */
export function observeStandaloneDictionaryLookup(
  options: DictionaryLookupOptions,
): DictionaryLookupOwner {
  const {
    reader,
    word,
    learningLanguage: requested = DEFAULT_LEARNING_LANGUAGE,
  } = options;
  if (!isLearningLanguage(requested))
    return unsupportedDictionaryLookup(options);
  const learningLanguage = requested;
  const scope = reader.getScope?.();
  let alive = true;
  let controller: AbortController | undefined;
  let epoch = 0;
  let unsubscribe = () => {};
  const admitted = () =>
    alive &&
    (!reader.getScope || (Boolean(scope) && reader.getScope() === scope));
  function dispose() {
    alive = false;
    epoch++;
    controller?.abort();
    unsubscribe();
  }
  function retire() {
    if (!alive) return;
    dispose();
    options.onChange({ data: null, pending: false });
    options.onScopeRetired();
  }
  function refresh() {
    if (!admitted()) {
      retire();
      return;
    }
    controller?.abort();
    const request = ++epoch;
    const active = new AbortController();
    controller = active;
    const current = () =>
      admitted() && epoch === request && !active.signal.aborted;
    let sources: InspectorSourceData[] = [];
    let cataloguePending = true;
    let dictionaryState: InspectorData["dictionaryState"];
    let dictionaryReason: InspectorData["dictionaryReason"];
    let failed = false;
    const publish = () => {
      if (!current()) return;
      options.onChange({
        data: {
          word,
          sources: [...sources],
          found: sources.some((source) => source.found),
          ...(dictionaryState ? { dictionaryState } : {}),
          ...(dictionaryReason ? { dictionaryReason } : {}),
          ...(failed ? { refreshFailed: true } : {}),
        },
        pending:
          cataloguePending ||
          sources.some((source) => source.status === "pending"),
      });
    };
    publish();
    void reader
      .sources({
        signal: active.signal,
        learningLanguage,
        force: true,
        onCached: () => {},
      })
      .then(async ({ data }) => {
        if (!current()) return;
        cataloguePending = false;
        const config = resolveDictionaryLookupConfig(
          data,
          options.sourceIds,
          learningLanguage,
        );
        dictionaryReason = config.dictionaryReason;
        dictionaryState = config.dictionaryState;
        sources = [...new Set(options.sourceIds ?? config.sourceIds)]
          .filter((id) => config.sourceMetaById.has(id))
          .map((id) => ({
            sourceId: id,
            displayName: config.sourceMetaById.get(id)?.display_name || id,
            found: false,
            entries: [],
            status:
              !config.skipLookup && config.sourceIds.includes(id)
                ? "pending"
                : "unavailable",
          }));
        publish();
        const queue = sources.flatMap((source, index) =>
          source.status === "pending" ? [index] : [],
        );
        let cursor = 0;
        await Promise.all(
          Array.from({ length: Math.min(2, queue.length) }, async () => {
            while (current() && cursor < queue.length) {
              const index = queue[cursor++];
              const source = sources[index];
              try {
                const result = await reader.lookup(word, [source.sourceId], {
                  signal: active.signal,
                  learningLanguage,
                  force: true,
                  onCached: () => {},
                });
                if (!current()) return;
                const match = result.data.results.find(
                  (item) =>
                    item &&
                    typeof item === "object" &&
                    "source_id" in item &&
                    item.source_id === source.sourceId,
                );
                if (!match)
                  throw new Error("Dictionary response omitted its source");
                const entry = toInspectorSourceData(
                  match,
                  config.sourceMetaById.get(source.sourceId),
                  options.explanationLocale,
                );
                sources[index] = {
                  ...entry,
                  status: entry.found ? "found" : "not-found",
                };
              } catch {
                if (!current()) return;
                failed = true;
                sources[index] = { ...source, status: "error" };
              }
              publish();
            }
          }),
        );
      })
      .catch(() => {
        if (!current()) return;
        cataloguePending = false;
        failed = true;
        dictionaryState = "unavailable";
        dictionaryReason = "temporarily_unavailable";
        publish();
      });
  }
  unsubscribe =
    reader.subscribe?.((event) => {
      if (event === "scope") retire();
    }) ?? (() => {});
  refresh();
  return { retry: refresh, dispose };
}
