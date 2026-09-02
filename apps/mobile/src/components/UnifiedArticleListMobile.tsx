import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  BookOpen,
  CheckCircle,
  ChevronDown,
  ChevronLeft,
  Settings,
  X,
} from "lucide-react-native";
import { contentProgressApi, sentenceStudyApi } from "@lumoralingo/api";
import {
  groupEpubUnitsByToc,
  getEpubUnitMetricLabel,
  isSentenceStudyCapableArticle,
  notifyContentProgressChanged,
  subscribeContentProgressChanged,
  type EpubTocItem,
} from "@lumoralingo/shared";
import { nativeWindFallbacks } from "../styles/nativeWindFallbacks";
import { surfaceStyles } from "../styles/surfaces";
import { colorTokens, rgbaToken } from "../styles/tokens";
import { NativeBottomSheet } from "./ui/NativeBottomSheet";
import { showNativeNotice } from "./ui/nativeNotice";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../utils/mobileActionFailure";

type ArticleStatus = "completed" | "in_progress" | "not_started";

interface BookItem {
  id?: string;
  filename?: string;
  title: string;
  article_count?: number;
  total_articles?: number;
  total_units?: number;
  indexed_units?: number | null;
  index_status?: string | null;
  index_error?: string | null;
  source_format?: string | null;
}

interface ArticleItem {
  source_id?: string;
  title: string;
  chapter?: string;
  index?: number | string;
  word_count?: number;
  sentence_count?: number;
  progress_total?: number;
  content_profile?: string;
  progress_unit?: string;
  content_progress?: {
    anchor?: { kind: "sentence" | "page"; index: number } | null;
    current_index?: number;
    total?: number;
    updated_at?: string | null;
  } | null;
  capabilities?: { supports_sentence_study?: boolean };
  status?: ArticleStatus;
  difficulty?: number;
}

type MetricType = "words" | "sentences";

type BookArticleCountMap = Record<string, number>;

const READING_UNITS_PAGE_SIZE = 80;
const READING_UNITS_REQUEST_LIMIT = 500;
const MOBILE_READING_INDEX_PENDING_STATUSES = new Set([
  "discovered",
  "queued",
  "indexing",
  "pending",
]);
const MOBILE_READING_INDEX_BLOCKING_STATUSES = new Set([
  ...MOBILE_READING_INDEX_PENDING_STATUSES,
  "failed",
  "migration_blocked",
  "pending_materialization",
]);

interface ArticleListPageState {
  total: number;
  nextOffset: number;
  hasMore: boolean;
}

const normalizeBookIdentifier = (value?: string | null) => {
  const text = typeof value === "string" ? value.trim() : "";
  return text || null;
};

const getMobileBookAliases = (book: BookItem) => {
  const aliases = [
    normalizeBookIdentifier(book.id),
    normalizeBookIdentifier(book.filename),
  ];
  return Array.from(
    new Set(aliases.filter((item): item is string => Boolean(item))),
  );
};

const getMobileBookKey = (book: BookItem) =>
  getMobileBookAliases(book)[0] || null;

const findMobileBookByIdentifier = (
  books: BookItem[],
  identifier?: string | null,
) => {
  const target = normalizeBookIdentifier(identifier);
  if (!target) return null;
  return (
    books.find((book) => getMobileBookAliases(book).includes(target)) || null
  );
};

const normalizeMobileBookIndexStatus = (book?: BookItem | null) => {
  const status = book?.index_status?.trim();
  return status || null;
};

export const isMobileBookUnavailable = (
  book?: BookItem | null,
  metricType: MetricType = "words",
) => {
  const status = normalizeMobileBookIndexStatus(book);
  if (!status) return false;
  if (status === "too_many_units") return metricType === "sentences";
  return MOBILE_READING_INDEX_BLOCKING_STATUSES.has(status);
};

const getMobileBookStatusLabel = (
  book?: BookItem | null,
  metricType: MetricType = "words",
) => {
  const status = normalizeMobileBookIndexStatus(book);
  if (status === "failed") return "Conversion failed";
  if (status === "migration_blocked") return "Learning migration";
  if (status === "pending_materialization") return "Unsupported";
  if (status === "too_many_units" && metricType === "sentences") {
    return "Too large for study";
  }
  if (status === "too_many_units") return null;
  if (status === "indexing") return "Indexing";
  if (status === "queued" || status === "discovered" || status === "pending") {
    return "Queued for indexing";
  }
  return null;
};

export const getMobileUnavailableBookMessage = (
  book?: BookItem | null,
  metricType: MetricType = "words",
) => {
  const status = normalizeMobileBookIndexStatus(book);
  if (status === "too_many_units" && metricType === "sentences") {
    return "This book is too large for Sentence Study. Reading is still available.";
  }
  if (MOBILE_READING_INDEX_PENDING_STATUSES.has(status ?? "")) {
    return "This book is still being indexed. Refresh the shelf and try again when indexing finishes.";
  }
  if (status === "migration_blocked") {
    return "Saved reading and review positions are being migrated. Try again after indexing finishes.";
  }
  if (status === "pending_materialization") {
    const sourceFormat =
      typeof book?.source_format === "string" && book.source_format.trim()
        ? book.source_format.trim().toUpperCase()
        : null;
    return sourceFormat
      ? `${sourceFormat} reading is not supported yet.`
      : "This local book format is not supported for Reading yet.";
  }
  const sourceFormat =
    typeof book?.source_format === "string" && book.source_format.trim()
      ? book.source_format.trim().toUpperCase()
      : null;

  if (sourceFormat && sourceFormat !== "EPUB") {
    return `${sourceFormat} conversion failed. Import a DRM-free EPUB instead.`;
  }

  return "This local book couldn't be indexed. Import a valid DRM-free EPUB instead.";
};

export const resolveMobileSelectedBookId = (
  books: BookItem[],
  initialBookId?: string | null,
  previousBookId?: string | null,
  metricType: MetricType = "words",
) => {
  const initialMatch = findMobileBookByIdentifier(books, initialBookId);
  if (initialMatch) return getMobileBookKey(initialMatch);

  const previousMatch = findMobileBookByIdentifier(books, previousBookId);
  if (previousMatch && !isMobileBookUnavailable(previousMatch, metricType)) {
    return getMobileBookKey(previousMatch);
  }

  const firstAvailable = books.find(
    (book) => !isMobileBookUnavailable(book, metricType),
  );
  return firstAvailable ? getMobileBookKey(firstAvailable) : null;
};

const getBookInlineArticleCount = (book: BookItem) => {
  const count = Number(
    book.article_count ??
      book.total_articles ??
      book.total_units ??
      book.indexed_units ??
      NaN,
  );
  return Number.isFinite(count) && count >= 0 ? count : null;
};

const getBookArticleCount = (
  book: BookItem,
  articleCountsByBookKey: BookArticleCountMap,
) => {
  const inlineCount = getBookInlineArticleCount(book);
  if (inlineCount !== null) return inlineCount;

  for (const alias of getMobileBookAliases(book)) {
    const count = Number(articleCountsByBookKey[alias]);
    if (Number.isFinite(count) && count >= 0) return count;
  }

  return null;
};

export const getMobileBookArticleCountLabel = (
  book: BookItem,
  articleCountsByBookKey: BookArticleCountMap,
  metricType: MetricType = "words",
) => {
  if (isMobileBookUnavailable(book, metricType)) {
    return getMobileBookStatusLabel(book, metricType) ?? "Not ready";
  }

  const count = getBookArticleCount(book, articleCountsByBookKey);
  if (count === null) return "Articles loading";
  return `${count} ${count === 1 ? "article" : "articles"}`;
};

const setBookArticleCountAliases = (
  counts: BookArticleCountMap,
  book: BookItem,
  count: number,
) => {
  const safeCount = Number(count);
  if (!Number.isFinite(safeCount) || safeCount < 0) return;
  getMobileBookAliases(book).forEach((alias) => {
    counts[alias] = safeCount;
  });
};

const resolveArticleCountFromResponse = (data: Record<string, unknown>) => {
  const explicitCount = Number(data.total_units ?? data.total_articles ?? NaN);
  if (Number.isFinite(explicitCount) && explicitCount >= 0)
    return explicitCount;

  const units = data.units;
  if (Array.isArray(units)) return units.length;

  const articles = data.articles;
  if (Array.isArray(articles)) return articles.length;

  return null;
};

const asRecord = (value: unknown): Record<string, unknown> | null => {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : null;
};

export const getMobileArticleLoadErrorMessage = (error: unknown) => {
  const errorRecord = asRecord(error);
  const details = asRecord(errorRecord?.details);
  const detailMessage =
    typeof details?.message === "string" ? details.message : undefined;
  const detailError =
    typeof details?.error === "string" ? details.error : undefined;
  const message = error instanceof Error ? error.message : errorRecord?.message;
  const status = Number(errorRecord?.status ?? NaN);

  if (
    status === 422 &&
    (detailMessage === "Local book conversion failed" ||
      message === "Local book conversion failed")
  ) {
    return /drm/i.test(`${detailError || ""} ${String(message || "")}`)
      ? "This book appears to be DRM-protected. Import a DRM-free EPUB and try again."
      : "This book couldn't be prepared for reading. Import a DRM-free EPUB and try again.";
  }

  return "We couldn't load the chapters. Try again.";
};

export const mobileBookDropdownStyles = {
  trigger: {
    maxWidth: "100%" as const,
  },
  title: {
    flexShrink: 1,
    minWidth: 0,
  },
  icon: {
    flexShrink: 0,
    marginLeft: 4,
  },
};

const mobileArticleRowStyles = StyleSheet.create({
  cardHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
    marginBottom: 4,
    minWidth: 0,
  },
  chapterLabel: {
    flexShrink: 1,
    minWidth: 0,
  },
  chapterStatus: {
    alignItems: "center",
    flexDirection: "row",
    flexShrink: 1,
    gap: 8,
    minWidth: 0,
  },
  content: {
    flex: 1,
    marginRight: 12,
    minWidth: 0,
  },
  markReadAction: {
    alignItems: "center",
    backgroundColor: "transparent",
    borderCurve: "continuous",
    borderRadius: 10,
    borderWidth: 0,
    flexDirection: "row",
    flexShrink: 0,
    minHeight: 36,
    paddingHorizontal: 6,
  },
  metricRow: {
    alignItems: "center",
    flexDirection: "row",
    minWidth: 0,
  },
  status: {
    alignItems: "center",
    flexDirection: "row",
    flexShrink: 0,
  },
});

export const filterArticlesForMetric = <T extends ArticleItem>(
  articles: T[],
  metricType: MetricType,
) => {
  if (metricType === "words") {
    return articles;
  }

  return articles.filter(isSentenceStudyCapableArticle);
};

export const getMobileArticleMetricLabel = (
  item: ArticleItem,
  metricType: MetricType,
) => {
  if (
    item.content_profile === "image_pages" ||
    item.content_profile === "fixed_layout" ||
    item.content_profile === "mixed"
  ) {
    return getEpubUnitMetricLabel(item);
  }

  if (metricType === "sentences") {
    return `${item.sentence_count || 0} sentences`;
  }

  const sentenceCount = Number(item.sentence_count || 0);
  const wordCount = Number(item.word_count || 0);
  const resolvedWordCount = wordCount > 0 ? wordCount : sentenceCount * 15;
  return `${sentenceCount} sentences · ${resolvedWordCount} words`;
};

const getMobileArticleProgressTotal = (item: ArticleItem) => {
  const total = Math.max(
    Number(item.content_progress?.total) || 0,
    Number(item.progress_total) || 0,
    Number(item.sentence_count) || 0,
  );
  return Number.isFinite(total) ? Math.floor(total) : 0;
};

export const getMobileArticleStatusLabel = (status?: string | null) => {
  if (status === "completed") return "COMPLETED";
  if (status === "in_progress") return "IN PROGRESS";
  return null;
};

interface UnifiedArticleListMobileProps {
  title: string;
  emptyText: string;
  showSettings?: boolean;
  showMarkRead?: boolean;
  metricType: MetricType;
  initialBookId?: string | null;
  dataSource?: UnifiedArticleListMobileDataSource;
  onBackPress?: () => void;
  onSettingsPress?: () => void;
  onArticlePress: (sourceId: string, sourceTitle?: string | null) => void;
}

export interface UnifiedArticleListMobileDataSource {
  getBooks: (
    ...args: Parameters<typeof sentenceStudyApi.getBooks>
  ) => ReturnType<typeof sentenceStudyApi.getBooks>;
  getArticles: (
    itemId?: string,
    options?: { limit?: number; offset?: number },
  ) => ReturnType<typeof sentenceStudyApi.getArticles>;
  putProgress: (
    ...args: Parameters<typeof contentProgressApi.putProgress>
  ) => ReturnType<typeof contentProgressApi.putProgress>;
}

type ArticleListRow =
  | {
      kind: "section";
      key: string;
      title: string;
      count: number;
      isCompleted: boolean;
      addTopMargin: boolean;
    }
  | {
      kind: "article";
      key: string;
      item: ArticleItem;
      sourceId: string;
    };

export default function UnifiedArticleListMobile({
  title,
  emptyText,
  showSettings = false,
  showMarkRead = false,
  metricType,
  initialBookId,
  dataSource,
  onBackPress,
  onSettingsPress,
  onArticlePress,
}: UnifiedArticleListMobileProps) {
  const [books, setBooks] = useState<BookItem[]>([]);
  const [articles, setArticles] = useState<ArticleItem[]>([]);
  const [articleListToc, setArticleListToc] = useState<EpubTocItem[]>([]);
  const [loadedArticlesBookId, setLoadedArticlesBookId] = useState<
    string | null
  >(null);
  const [articleListPage, setArticleListPage] = useState<ArticleListPageState>({
    total: 0,
    nextOffset: 0,
    hasMore: false,
  });
  const [selectedBookId, setSelectedBookId] = useState<string | null>(
    initialBookId ?? null,
  );
  const [articleCountsByBookKey, setArticleCountsByBookKey] =
    useState<BookArticleCountMap>({});
  const [isLoadingBooks, setIsLoadingBooks] = useState(true);
  const [bookLoadFailed, setBookLoadFailed] = useState(false);
  const [isLoadingArticles, setIsLoadingArticles] = useState(false);
  const [isLoadingMoreArticles, setIsLoadingMoreArticles] = useState(false);
  const [articleLoadError, setArticleLoadError] = useState<string | null>(null);
  const [isBookModalVisible, setIsBookModalVisible] = useState(false);
  const [markingReadSourceIds, setMarkingReadSourceIds] = useState<Set<string>>(
    () => new Set(),
  );
  const hasFocusedOnceRef = useRef(false);
  const articleRequestGenerationRef = useRef(0);
  const booksRef = useRef<BookItem[]>([]);
  const articleListPageRef = useRef(articleListPage);
  const loadedArticleCountRef = useRef(articles.length);
  const selectedBookIdRef = useRef(selectedBookId);
  const articleDataSource = useMemo<UnifiedArticleListMobileDataSource>(
    () =>
      dataSource ?? {
        getBooks: (...args) => sentenceStudyApi.getBooks(...args),
        getArticles: (itemId) => sentenceStudyApi.getArticles(itemId),
        putProgress: (...args) => contentProgressApi.putProgress(...args),
      },
    [dataSource],
  );

  useEffect(() => {
    selectedBookIdRef.current = selectedBookId;
  }, [selectedBookId]);

  useEffect(() => {
    booksRef.current = books;
  }, [books]);

  useEffect(() => {
    articleListPageRef.current = articleListPage;
  }, [articleListPage]);

  useEffect(() => {
    loadedArticleCountRef.current = articles.length;
  }, [articles.length]);

  const loadBooks = useCallback(async () => {
    setIsLoadingBooks(true);
    setBookLoadFailed(false);
    try {
      const data = await articleDataSource.getBooks();
      const items = (data.items || data.books || []) as BookItem[];
      booksRef.current = items;
      setBooks(items);
      setArticleCountsByBookKey((prev) => {
        const next = { ...prev };
        items.forEach((item) => {
          const count = getBookInlineArticleCount(item);
          if (count !== null) {
            setBookArticleCountAliases(next, item, count);
          }
        });
        return next;
      });
      setSelectedBookId((prev) => {
        return resolveMobileSelectedBookId(
          items,
          initialBookId,
          prev,
          metricType,
        );
      });
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "reading.book_catalog.load",
      });
      setBookLoadFailed(true);
    } finally {
      setIsLoadingBooks(false);
    }
  }, [articleDataSource, initialBookId, metricType]);

  useEffect(() => {
    void loadBooks();
  }, [loadBooks]);

  useEffect(() => {
    if (!initialBookId || books.length === 0) return;
    setSelectedBookId(
      resolveMobileSelectedBookId(books, initialBookId, null, metricType),
    );
  }, [books, initialBookId, metricType]);

  useEffect(() => {
    if (!isBookModalVisible || books.length === 0) return;

    const missingBooks = books.filter(
      (book) =>
        getMobileBookKey(book) &&
        !isMobileBookUnavailable(book, metricType) &&
        getBookArticleCount(book, articleCountsByBookKey) === null,
    );
    if (missingBooks.length === 0) return;

    let cancelled = false;

    const loadBookCounts = async () => {
      const results = await Promise.all(
        missingBooks.map(async (book) => {
          const bookKey = getMobileBookKey(book);
          if (!bookKey) return null;
          try {
            const data = (await articleDataSource.getArticles(
              bookKey,
              metricType === "words" ? { limit: 1, offset: 0 } : undefined,
            )) as Record<string, unknown>;
            const count = resolveArticleCountFromResponse(data);
            return count === null ? null : { book, count };
          } catch (error) {
            reportMobileActionFailure(error, {
              operation: "reading.book_article_count.load",
              severity: "warning",
            });
            return null;
          }
        }),
      );

      if (cancelled) return;

      setArticleCountsByBookKey((prev) => {
        const next = { ...prev };
        let changed = false;
        results.forEach((result) => {
          if (!result) return;
          getMobileBookAliases(result.book).forEach((alias) => {
            if (next[alias] !== result.count) {
              next[alias] = result.count;
              changed = true;
            }
          });
        });
        return changed ? next : prev;
      });
    };

    void loadBookCounts();

    return () => {
      cancelled = true;
    };
  }, [
    articleCountsByBookKey,
    articleDataSource,
    books,
    isBookModalVisible,
    metricType,
  ]);

  const loadArticles = useCallback(
    async ({
      append = false,
      limit,
      offset = 0,
      showLoading = true,
    }: {
      append?: boolean;
      limit?: number;
      offset?: number;
      showLoading?: boolean;
    } = {}) => {
      const requestGeneration = ++articleRequestGenerationRef.current;

      if (!selectedBookId) {
        setArticles([]);
        setArticleListToc([]);
        setLoadedArticlesBookId(null);
        setArticleLoadError(null);
        setArticleListPage({ total: 0, nextOffset: 0, hasMore: false });
        setIsLoadingArticles(false);
        setIsLoadingMoreArticles(false);
        return;
      }

      const requestBookId = selectedBookId;
      const isCurrentRequest = () =>
        articleRequestGenerationRef.current === requestGeneration &&
        selectedBookIdRef.current === requestBookId;
      const requestLimit = Math.max(
        1,
        Math.floor(limit ?? READING_UNITS_PAGE_SIZE),
      );
      const requestOffset = Math.max(0, Math.floor(offset));
      const shouldPageArticles = metricType === "words";
      const selectedBook = findMobileBookByIdentifier(
        booksRef.current,
        requestBookId,
      );

      if (isMobileBookUnavailable(selectedBook, metricType)) {
        setArticles([]);
        setArticleListToc([]);
        setLoadedArticlesBookId(requestBookId);
        setArticleListPage({ total: 0, nextOffset: 0, hasMore: false });
        setIsLoadingArticles(false);
        setIsLoadingMoreArticles(false);
        setArticleLoadError(
          getMobileUnavailableBookMessage(selectedBook, metricType),
        );
        return;
      }

      if (append) {
        setIsLoadingMoreArticles(true);
      } else if (showLoading) {
        setIsLoadingMoreArticles(false);
        setIsLoadingArticles(true);
        setArticles([]);
        setArticleListToc([]);
        setArticleListPage({ total: 0, nextOffset: 0, hasMore: false });
      } else {
        setIsLoadingMoreArticles(false);
      }
      setArticleLoadError(null);
      try {
        let data: Awaited<
          ReturnType<UnifiedArticleListMobileDataSource["getArticles"]>
        >;
        if (!shouldPageArticles) {
          data = await articleDataSource.getArticles(requestBookId);
          if (!isCurrentRequest()) return;
        } else {
          const combinedUnits: ArticleItem[] = [];
          let nextRequestOffset = requestOffset;
          let firstPage: Record<string, any> | null = null;
          let lastPage: Record<string, any> | null = null;

          while (combinedUnits.length < requestLimit) {
            const pageLimit = Math.min(
              READING_UNITS_REQUEST_LIMIT,
              requestLimit - combinedUnits.length,
            );
            const page = (await articleDataSource.getArticles(requestBookId, {
              limit: pageLimit,
              offset: nextRequestOffset,
            })) as Record<string, any>;
            if (!isCurrentRequest()) return;

            firstPage ??= page;
            lastPage = page;
            const pageUnits = (page.units ||
              page.articles ||
              []) as ArticleItem[];
            combinedUnits.push(...pageUnits);

            const responseOffset = Number.isFinite(Number(page.offset))
              ? Number(page.offset)
              : nextRequestOffset;
            const nextOffset = responseOffset + pageUnits.length;
            const total = resolveArticleCountFromResponse(page);
            const hasMore = Boolean(
              page.has_more ?? (total !== null && nextOffset < total),
            );
            if (
              pageUnits.length === 0 ||
              !hasMore ||
              nextOffset <= nextRequestOffset
            ) {
              break;
            }
            nextRequestOffset = nextOffset;
          }

          data = {
            ...(firstPage || {}),
            ...(lastPage || {}),
            units: combinedUnits,
            offset: requestOffset,
            toc: firstPage?.toc ?? lastPage?.toc,
          } as Awaited<
            ReturnType<UnifiedArticleListMobileDataSource["getArticles"]>
          >;
        }
        const loadedArticles = (data.units ||
          data.articles ||
          []) as ArticleItem[];
        const tocData = Array.isArray((data as Record<string, unknown>).toc)
          ? (data as { toc: EpubTocItem[] }).toc
          : [];
        const filteredArticles = filterArticlesForMetric(
          loadedArticles,
          metricType,
        );
        const count = resolveArticleCountFromResponse(
          data as Record<string, unknown>,
        );
        if (count !== null && selectedBook) {
          setArticleCountsByBookKey((prev) => {
            const next = { ...prev };
            setBookArticleCountAliases(next, selectedBook, count);
            return next;
          });
        }
        setArticles((prev) => {
          if (!append) return filteredArticles;
          const merged = new Map<string, ArticleItem>();
          prev.forEach((article, index) => {
            const key =
              article.source_id || `${requestBookId}:${article.index ?? index}`;
            merged.set(key, article);
          });
          filteredArticles.forEach((article, index) => {
            const key =
              article.source_id ||
              `${requestBookId}:${article.index ?? requestOffset + index}`;
            merged.set(key, article);
          });
          return Array.from(merged.values());
        });
        if (!append) {
          setArticleListToc(tocData);
        }
        const responseOffset = Number.isFinite(Number(data.offset))
          ? Number(data.offset)
          : requestOffset;
        const nextOffset = responseOffset + loadedArticles.length;
        const totalUnits =
          count ?? (shouldPageArticles ? nextOffset : loadedArticles.length);
        const hasMore = shouldPageArticles
          ? Boolean(data.has_more ?? nextOffset < totalUnits)
          : false;
        setArticleListPage({ total: totalUnits, nextOffset, hasMore });
        setLoadedArticlesBookId(requestBookId);
        setArticleLoadError(null);
      } catch (error) {
        if (!isCurrentRequest()) return;
        reportMobileActionFailure(error, {
          operation: append
            ? "reading.chapter_list.load_more"
            : "reading.chapter_list.load",
          severity: append ? "warning" : "error",
        });
        if (!append && showLoading) {
          setArticles([]);
          setLoadedArticlesBookId(requestBookId);
          setArticleListPage({ total: 0, nextOffset: 0, hasMore: false });
          setArticleLoadError(getMobileArticleLoadErrorMessage(error));
        }
      } finally {
        if (isCurrentRequest()) {
          if (append) {
            setIsLoadingMoreArticles(false);
          } else {
            setIsLoadingMoreArticles(false);
            setIsLoadingArticles(false);
          }
        }
      }
    },
    [articleDataSource, metricType, selectedBookId],
  );

  useEffect(() => {
    if (!selectedBookId) {
      setArticles([]);
      setArticleListToc([]);
      setArticleLoadError(null);
      setArticleListPage({ total: 0, nextOffset: 0, hasMore: false });
      setIsLoadingArticles(false);
      setIsLoadingMoreArticles(false);
      return;
    }

    if (isLoadingBooks) return;

    void loadArticles();
  }, [isLoadingBooks, loadArticles, selectedBookId]);

  const refreshLoadedArticles = useCallback(() => {
    const currentPage = articleListPageRef.current;
    const refreshLimit =
      metricType === "words"
        ? Math.max(
            READING_UNITS_PAGE_SIZE,
            currentPage.nextOffset,
            loadedArticleCountRef.current,
          )
        : undefined;
    void loadArticles({
      append: false,
      limit: refreshLimit,
      offset: 0,
      showLoading: false,
    });
  }, [loadArticles, metricType]);

  useFocusEffect(
    useCallback(() => {
      if (!selectedBookId || isLoadingBooks) {
        hasFocusedOnceRef.current = false;
        return;
      }

      const unsubscribeProgressChanged =
        metricType === "words"
          ? subscribeContentProgressChanged((event) => {
              if (event.sourceType !== "epub") return;
              refreshLoadedArticles();
            })
          : () => undefined;

      if (!hasFocusedOnceRef.current) {
        hasFocusedOnceRef.current = true;
        return unsubscribeProgressChanged;
      }

      refreshLoadedArticles();
      return unsubscribeProgressChanged;
    }, [isLoadingBooks, metricType, refreshLoadedArticles, selectedBookId]),
  );

  const handleLoadMoreArticles = useCallback(() => {
    if (
      metricType !== "words" ||
      !selectedBookId ||
      isLoadingArticles ||
      isLoadingMoreArticles ||
      !articleListPage.hasMore
    ) {
      return;
    }

    void loadArticles({
      append: true,
      offset: articleListPage.nextOffset,
      showLoading: false,
    });
  }, [
    articleListPage.hasMore,
    articleListPage.nextOffset,
    isLoadingArticles,
    isLoadingMoreArticles,
    loadArticles,
    metricType,
    selectedBookId,
  ]);

  const currentBook = useMemo(
    () => findMobileBookByIdentifier(books, selectedBookId),
    [books, selectedBookId],
  );

  const { completedArticles, nonCompletedArticles } = useMemo(() => {
    const completed: ArticleItem[] = [];
    const nonCompleted: ArticleItem[] = [];
    articles.forEach((article) => {
      if (article.status === "completed") {
        completed.push(article);
      } else {
        nonCompleted.push(article);
      }
    });

    const sortByIndex = (a: ArticleItem, b: ArticleItem) => {
      const idxA = Number(a.index);
      const idxB = Number(b.index);
      return idxA - idxB;
    };

    return {
      completedArticles: completed.sort(sortByIndex),
      nonCompletedArticles: nonCompleted.sort(sortByIndex),
    };
  }, [articles]);

  const tocArticleGroups = useMemo(() => {
    if (metricType !== "words" || articleListToc.length === 0) return [];
    return groupEpubUnitsByToc(
      articleListToc,
      articles.map((article) => {
        const index = Number(article.index);
        return {
          ...article,
          index: Number.isFinite(index) ? index : null,
        };
      }),
    );
  }, [articleListToc, articles, metricType]);
  const shouldGroupArticlesByToc = tocArticleGroups.length > 0;

  const resolveSourceId = useCallback(
    (item: ArticleItem) => {
      if (item.source_id) return item.source_id;
      const idx = Number(item.index);
      if (!selectedBookId || !Number.isFinite(idx)) return null;
      return `epub:${selectedBookId}:${idx}`;
    },
    [selectedBookId],
  );

  const handleMarkArticleRead = useCallback(
    async (item: ArticleItem, sourceId: string) => {
      if (item.status === "completed") return;

      const total = getMobileArticleProgressTotal(item);
      if (total <= 0) return;

      const anchorKind = item.progress_unit === "page" ? "page" : "sentence";
      setMarkingReadSourceIds((prev) => {
        if (prev.has(sourceId)) return prev;
        const next = new Set(prev);
        next.add(sourceId);
        return next;
      });

      try {
        const response = await articleDataSource.putProgress({
          source_type: "epub",
          source_id: sourceId,
          anchor: { kind: anchorKind, index: Math.max(0, total - 1) },
        });
        const updatedAt = new Date().toISOString();
        setArticles((prev) =>
          prev.map((article) => {
            const articleSourceId = resolveSourceId(article);
            if (articleSourceId !== sourceId) return article;
            return {
              ...article,
              status: "completed",
              content_progress: {
                anchor: { kind: anchorKind, index: Math.max(0, total - 1) },
                current_index: total,
                total,
                updated_at: updatedAt,
              },
            };
          }),
        );
        notifyContentProgressChanged({
          sourceType: "epub",
          sourceId: response?.source_id || sourceId,
          status: response?.is_completed ? "finished" : "progress",
          origin: "mobile",
        });
      } catch (error) {
        const feedback = getMobileActionFailureFeedback(
          error,
          {
            title: "Chapter not marked as read",
            message:
              "We couldn't save this update. The chapter is still marked unread. Try again.",
          },
          { operation: "reading.chapter.mark_read" },
        );
        showNativeNotice({
          ...feedback,
          tone: "warning",
          dedupeKey: `reading-mark-read-failed:${sourceId}`,
        });
      } finally {
        setMarkingReadSourceIds((prev) => {
          const next = new Set(prev);
          next.delete(sourceId);
          return next;
        });
      }
    },
    [articleDataSource, resolveSourceId],
  );

  const articleListRows = useMemo<ArticleListRow[]>(() => {
    const rows: ArticleListRow[] = [];
    const pushSection = (
      sectionTitle: string,
      data: ArticleItem[],
      isCompletedSection = sectionTitle.includes("Completed"),
    ) => {
      if (data.length === 0) return;
      rows.push({
        kind: "section",
        key: `section:${sectionTitle}`,
        title: sectionTitle,
        count: data.length,
        isCompleted: isCompletedSection,
        addTopMargin: rows.length > 0,
      });
      data.forEach((item) => {
        const sourceId = resolveSourceId(item);
        if (!sourceId) return;
        rows.push({
          kind: "article",
          key: `article:${sourceId}`,
          item,
          sourceId,
        });
      });
    };

    if (shouldGroupArticlesByToc) {
      tocArticleGroups.forEach((group) => {
        pushSection(group.title, group.units, false);
      });
      return rows;
    }

    pushSection("01. To Read", nonCompletedArticles);
    pushSection(
      `${nonCompletedArticles.length > 0 ? "02." : "01."} Completed`,
      completedArticles,
    );

    return rows;
  }, [
    completedArticles,
    nonCompletedArticles,
    resolveSourceId,
    shouldGroupArticlesByToc,
    tocArticleGroups,
  ]);

  const renderArticleListRow = useCallback(
    ({ item: row }: { item: ArticleListRow }) => {
      if (row.kind === "section") {
        return (
          <View
            className={`flex-row items-center justify-between mb-4 ${row.addTopMargin ? "mt-6" : ""}`}
          >
            <View className="flex-row items-center">
              {row.isCompleted ? (
                <CheckCircle size={14} color={colorTokens.text.primary} />
              ) : null}
              <Text className="text-sm font-bold font-mono uppercase tracking-wider ml-2 text-text-muted">
                {row.title}
              </Text>
            </View>
            <Text className="text-sm font-mono text-text-secondary">
              {row.count}
            </Text>
          </View>
        );
      }

      const { item, sourceId } = row;
      const statusLabel = getMobileArticleStatusLabel(item.status);
      const isCompleted = item.status === "completed";
      const isMarkingRead = markingReadSourceIds.has(sourceId);
      const canMarkRead = getMobileArticleProgressTotal(item) > 0;
      const unitNumber = Number(item.index) + 1;
      const fallbackChapterLabel = Number.isFinite(unitNumber)
        ? `${shouldGroupArticlesByToc ? "Unit" : "Chapter"} ${unitNumber.toString().padStart(2, "0")}`
        : shouldGroupArticlesByToc
          ? "Unit"
          : "Chapter";

      return (
        <TouchableOpacity
          className="bg-surface-card p-4 rounded-xl border border-border mb-3 active:bg-surface-raised"
          style={nativeWindFallbacks.borderDefault}
          onPress={() => onArticlePress(sourceId, currentBook?.title || null)}
        >
          <View className="flex-row justify-between items-start">
            <View style={mobileArticleRowStyles.content}>
              <View
                style={mobileArticleRowStyles.cardHeader}
                testID={`article-card-header-${sourceId}`}
              >
                <View
                  style={mobileArticleRowStyles.chapterStatus}
                  testID={`article-chapter-status-${sourceId}`}
                >
                  <Text
                    className="text-text-secondary text-xs font-mono"
                    numberOfLines={1}
                    style={mobileArticleRowStyles.chapterLabel}
                  >
                    {item.chapter || fallbackChapterLabel}
                  </Text>
                  {statusLabel === "COMPLETED" && (
                    <View style={mobileArticleRowStyles.status}>
                      <CheckCircle size={12} color={colorTokens.text.primary} />
                      <Text className="text-action-primary-bg text-[10px] ml-1 font-mono">
                        {statusLabel}
                      </Text>
                    </View>
                  )}
                  {statusLabel === "IN PROGRESS" && (
                    <View style={mobileArticleRowStyles.status}>
                      <View className="w-2 h-2 rounded-full bg-status-warning-fg" />
                      <Text
                        className="text-status-warning-fg text-[10px] ml-1 font-mono"
                        numberOfLines={1}
                      >
                        {statusLabel}
                      </Text>
                    </View>
                  )}
                </View>
                {showMarkRead && (
                  <Pressable
                    testID={`article-mark-read-${sourceId}`}
                    accessibilityLabel={
                      isCompleted
                        ? `${item.title} already marked read`
                        : `Mark ${item.title} as read`
                    }
                    accessibilityRole="button"
                    style={[
                      mobileArticleRowStyles.markReadAction,
                      { opacity: isCompleted || !canMarkRead ? 0.6 : 1 },
                    ]}
                    disabled={isCompleted || isMarkingRead || !canMarkRead}
                    hitSlop={4}
                    onPress={() => {
                      void handleMarkArticleRead(item, sourceId);
                    }}
                  >
                    {isMarkingRead ? (
                      <ActivityIndicator
                        color={colorTokens.action.primaryBg}
                        size="small"
                      />
                    ) : (
                      <CheckCircle
                        size={13}
                        color={colorTokens.action.primaryBg}
                      />
                    )}
                    <Text className="ml-1.5 text-xs font-semibold text-action-primary-bg">
                      {isCompleted
                        ? "Read"
                        : isMarkingRead
                          ? "Saving"
                          : "Mark read"}
                    </Text>
                  </Pressable>
                )}
              </View>
              <Text
                className="text-text-primary text-lg font-serif mb-2"
                numberOfLines={2}
              >
                {item.title}
              </Text>
              <View
                style={mobileArticleRowStyles.metricRow}
                testID={`article-metric-${sourceId}`}
              >
                <View
                  className="bg-surface-canvas px-2 py-0.5 rounded border border-border"
                  style={nativeWindFallbacks.borderDefault}
                >
                  <Text className="text-text-muted text-[10px] font-mono">
                    {getMobileArticleMetricLabel(item, metricType)}
                  </Text>
                </View>
              </View>
            </View>
            <View
              className="w-2 h-full rounded-full"
              style={{
                backgroundColor:
                  (item.difficulty || 0) > 3
                    ? colorTokens.status.error
                    : colorTokens.action.primaryBg,
                opacity: 0.2,
              }}
            />
          </View>
        </TouchableOpacity>
      );
    },
    [
      handleMarkArticleRead,
      currentBook?.title,
      markingReadSourceIds,
      metricType,
      onArticlePress,
      shouldGroupArticlesByToc,
      showMarkRead,
    ],
  );

  const isAwaitingSelectedBookArticles = Boolean(
    selectedBookId && loadedArticlesBookId !== selectedBookId,
  );

  const articleListFooter = isLoadingMoreArticles ? (
    <View className="items-center py-4">
      <ActivityIndicator color={colorTokens.text.primary} size="small" />
      <Text className="mt-2 text-xs text-text-muted">
        Loading more chapters...
      </Text>
    </View>
  ) : null;

  if (isLoadingBooks || isLoadingArticles || isAwaitingSelectedBookArticles) {
    return (
      <View
        className="flex-1 justify-center items-center bg-surface-canvas"
        style={surfaceStyles.page}
      >
        <ActivityIndicator color={colorTokens.text.primary} size="large" />
      </View>
    );
  }

  if (bookLoadFailed) {
    return (
      <SafeAreaView
        className="flex-1 items-center justify-center bg-surface-canvas px-6"
        style={surfaceStyles.page}
      >
        <BookOpen size={48} color={colorTokens.text.secondary} />
        <Text className="mt-4 text-center text-lg font-semibold text-text-primary">
          Books unavailable
        </Text>
        <Text
          accessibilityLiveRegion="polite"
          accessibilityRole="alert"
          className="mt-2 text-center leading-5 text-text-muted"
        >
          We couldn't load your books. Try again.
        </Text>
        <View className="mt-5 flex-row gap-3">
          <TouchableOpacity
            accessibilityRole="button"
            className="rounded-lg bg-action-primary-bg px-5 py-3"
            onPress={() => void loadBooks()}
          >
            <Text className="text-sm font-semibold text-text-inverse">
              Try again
            </Text>
          </TouchableOpacity>
          {onBackPress ? (
            <TouchableOpacity
              accessibilityRole="button"
              className="rounded-lg border border-border-default bg-surface-card px-5 py-3"
              onPress={onBackPress}
              style={nativeWindFallbacks.borderDefault}
            >
              <Text className="text-sm font-semibold text-text-primary">
                Back
              </Text>
            </TouchableOpacity>
          ) : null}
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView
      className="flex-1 bg-surface-canvas"
      style={surfaceStyles.page}
    >
      <View className="flex-1 px-4 pt-4">
        <View className="flex-row items-center justify-between mb-6">
          {onBackPress ? (
            <TouchableOpacity
              className="mr-3 flex-row items-center rounded-full border border-border bg-surface-card px-3 py-2"
              style={nativeWindFallbacks.borderDefault}
              onPress={onBackPress}
            >
              <ChevronLeft color={colorTokens.text.secondary} size={16} />
              <Text className="ml-1 text-xs font-semibold uppercase tracking-wide text-text-secondary">
                Back
              </Text>
            </TouchableOpacity>
          ) : null}
          <View className="flex-1">
            <Text className="text-text-primary text-2xl font-bold font-sans">
              {title}
            </Text>
            <TouchableOpacity
              className="flex-row items-center mt-1"
              style={mobileBookDropdownStyles.trigger}
              onPress={() => setIsBookModalVisible(true)}
            >
              <Text
                className="text-text-muted text-sm"
                ellipsizeMode="tail"
                numberOfLines={1}
                style={mobileBookDropdownStyles.title}
              >
                {currentBook?.title || "Select Book"}
              </Text>
              <ChevronDown
                size={16}
                color={colorTokens.text.muted}
                style={mobileBookDropdownStyles.icon}
              />
            </TouchableOpacity>
          </View>
          {showSettings && onSettingsPress && (
            <TouchableOpacity
              accessibilityLabel="Open reading settings"
              accessibilityRole="button"
              className="bg-surface-card p-2 rounded-full border border-border"
              style={nativeWindFallbacks.borderDefault}
              onPress={onSettingsPress}
            >
              <Settings size={20} color={colorTokens.text.secondary} />
            </TouchableOpacity>
          )}
        </View>

        {articleLoadError ? (
          <View className="items-center py-20 px-6">
            <BookOpen size={48} color={colorTokens.text.secondary} />
            <Text className="text-text-primary mt-4 text-center text-lg font-semibold">
              Unable to open this book
            </Text>
            <Text
              accessibilityLiveRegion="polite"
              accessibilityRole="alert"
              className="text-text-muted mt-2 text-center leading-5"
            >
              {articleLoadError}
            </Text>
            <TouchableOpacity
              accessibilityRole="button"
              className="mt-5 rounded-lg border border-border-default bg-surface-card px-5 py-3"
              onPress={() => void loadArticles()}
              style={nativeWindFallbacks.borderDefault}
            >
              <Text className="text-text-primary text-sm font-semibold">
                Try again
              </Text>
            </TouchableOpacity>
          </View>
        ) : articles.length === 0 ? (
          <View className="items-center py-20">
            <BookOpen size={48} color={colorTokens.text.secondary} />
            <Text className="text-text-muted mt-4">{emptyText}</Text>
          </View>
        ) : (
          <FlatList
            data={articleListRows}
            renderItem={renderArticleListRow}
            keyExtractor={(item) => item.key}
            ListFooterComponent={articleListFooter}
            onEndReached={handleLoadMoreArticles}
            onEndReachedThreshold={0.4}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: 100 }}
            initialNumToRender={12}
            maxToRenderPerBatch={8}
            windowSize={7}
          />
        )}
      </View>

      <NativeBottomSheet
        visible={isBookModalVisible}
        onDismiss={() => setIsBookModalVisible(false)}
        snapPoints={["55%", "100%"]}
        testID="book-selector-sheet"
      >
        <View
          style={{
            flex: 1,
            backgroundColor: colorTokens.surface.raised,
            padding: 24,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: 16,
            }}
          >
            <Text
              style={{
                color: colorTokens.text.primary,
                fontSize: 20,
                fontWeight: "bold",
                fontFamily: "sans-serif",
              }}
            >
              Select Book
            </Text>
            <TouchableOpacity
              accessibilityLabel="Close book selector"
              accessibilityRole="button"
              onPress={() => setIsBookModalVisible(false)}
            >
              <X size={24} color={colorTokens.text.muted} />
            </TouchableOpacity>
          </View>

          <FlatList
            data={books}
            keyExtractor={(item) => item.id || item.filename || item.title}
            renderItem={({ item }) => {
              const key = getMobileBookKey(item);
              const isUnavailable = isMobileBookUnavailable(item, metricType);
              const isSelected = Boolean(
                selectedBookId &&
                getMobileBookAliases(item).includes(selectedBookId),
              );
              return (
                <TouchableOpacity
                  disabled={isUnavailable}
                  style={{
                    padding: 16,
                    borderRadius: 12,
                    marginBottom: 8,
                    borderWidth: 1,
                    borderColor: isSelected
                      ? colorTokens.action.primaryBg
                      : colorTokens.border.subtle,
                    backgroundColor: isSelected
                      ? rgbaToken(colorTokens.action.primaryBgRgb, 0.1)
                      : isUnavailable
                        ? rgbaToken(colorTokens.action.primaryBgRgb, 0.03)
                        : "transparent",
                    opacity: isUnavailable ? 0.65 : 1,
                  }}
                  onPress={() => {
                    if (isUnavailable) return;
                    setSelectedBookId(key);
                    setIsBookModalVisible(false);
                  }}
                >
                  <Text
                    style={{
                      fontSize: 18,
                      fontFamily: "serif",
                      fontWeight: "bold",
                      color: isUnavailable
                        ? colorTokens.text.muted
                        : isSelected
                          ? colorTokens.action.primaryBg
                          : colorTokens.text.primary,
                    }}
                  >
                    {item.title}
                  </Text>
                  <Text
                    style={{
                      color: colorTokens.text.muted,
                      fontSize: 12,
                      marginTop: 4,
                    }}
                  >
                    {getMobileBookArticleCountLabel(
                      item,
                      articleCountsByBookKey,
                      metricType,
                    )}
                  </Text>
                </TouchableOpacity>
              );
            }}
            style={{ maxHeight: 400 }}
          />
        </View>
      </NativeBottomSheet>
    </SafeAreaView>
  );
}
