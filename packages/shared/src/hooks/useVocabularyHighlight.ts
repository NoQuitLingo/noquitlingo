import { useEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { vocabularyApi } from "@noquitlingo/api";
import {
  DEFAULT_LEARNING_LANGUAGE,
  getVocabularyHighlightOptions,
} from "../language/learningLanguage";
import { reportSharedActionFailure } from "../utils/actionFailureFeedback";

export interface HighlightOption {
  label: string;
  value: string;
  range?: [number, number];
}

export const HIGHLIGHT_OPTIONS: HighlightOption[] = [
  ...getVocabularyHighlightOptions(DEFAULT_LEARNING_LANGUAGE),
];

export interface UseVocabularyHighlightOptions {
  /** 高亮选项索引 */
  optionIndex: number;

  /** 是否启用 */
  enabled?: boolean;

  /** 已知词汇（排除） */
  knownWords?: Set<string>;
  /** Current single target language. Defaults to English for compatibility. */
  learningLanguage?: string;
}

export interface UseVocabularyHighlightReturn {
  /** 高亮词汇集合 */
  highlightSet: Set<string>;

  /** 是否加载中 */
  isLoading: boolean;

  /** 当前选项 */
  currentOption: HighlightOption | null;
  /** Stable product copy; the underlying failure is diagnostic-only. */
  error: string | null;
  failure: unknown;
  refetch: () => Promise<unknown>;
}

export function useVocabularyHighlight(
  options: UseVocabularyHighlightOptions,
): UseVocabularyHighlightReturn {
  const {
    optionIndex,
    enabled = true,
    knownWords = new Set(),
    learningLanguage = DEFAULT_LEARNING_LANGUAGE,
  } = options;

  const languageOptions = getVocabularyHighlightOptions(learningLanguage);
  const currentOption =
    languageOptions[optionIndex] || languageOptions[0] || null;

  // 获取词汇表
  const query = useQuery({
    queryKey: ["vocabulary", currentOption?.value, currentOption?.range],
    queryFn: async () => {
      if (!currentOption) return new Set<string>();
      const result = await vocabularyApi.getVocabularyList(
        currentOption.value,
        currentOption.range,
      );
      return new Set(result.words.map((w: string) => w.toLowerCase()));
    },
    enabled: enabled && currentOption !== null,
    staleTime: 1000 * 60 * 60, // 1 hour
  });
  const { data: vocabulary, isLoading } = query;

  useEffect(() => {
    if (!query.error) return;
    reportSharedActionFailure(query.error, {
      operation: "reading.vocabulary_highlights.load",
      severity: "warning",
    });
  }, [query.error]);

  // 计算高亮集合（排除已知词汇）
  const highlightSet = useMemo(() => {
    if (!vocabulary) return new Set<string>();

    const result = new Set<string>();
    vocabulary.forEach((word) => {
      if (!knownWords.has(word)) {
        result.add(word);
      }
    });
    return result;
  }, [vocabulary, knownWords]);

  return {
    highlightSet,
    isLoading,
    currentOption,
    error: query.isError ? "Word highlights are unavailable. Try again." : null,
    failure: query.error,
    refetch: query.refetch,
  };
}
