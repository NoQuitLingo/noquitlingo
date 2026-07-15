import type { DictionaryRuntimeState } from "@lumoralingo/api";

export const DICTIONARY_UNAVAILABLE_TITLE = "暂无可用词典";

export const DICTIONARY_UNAVAILABLE_DESCRIPTION =
  "完成词典配置后，即可查询单词释义、例句和发音。";

type DictionaryRuntimeSource = {
  status?: string;
  capabilities?: readonly string[];
};

export const normalizeDictionaryRuntimeState = (
  state: DictionaryRuntimeState | undefined,
  items: readonly DictionaryRuntimeSource[],
): DictionaryRuntimeState => {
  if (
    state === "ready" ||
    state === "unconfigured" ||
    state === "invalid" ||
    state === "unavailable"
  ) {
    return state;
  }
  if (items.length === 0) {
    return "unconfigured";
  }

  const hasQueryableEntrySource = items.some(
    (source) =>
      source.status === "ready" && source.capabilities?.includes("entry"),
  );
  const hasNonReadySource = items.some(
    (source) => source.status !== "ready",
  );

  return hasQueryableEntrySource && !hasNonReadySource ? "ready" : "invalid";
};
