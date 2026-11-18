import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AppState } from "react-native";
import {
  useFocusEffect,
  useGlobalSearchParams,
  useNavigation,
} from "expo-router";
import { authService } from "@lumoralingo/api";
import {
  getAdjacentNavigableEpubTocItems,
  type EpubTocItem,
} from "@lumoralingo/shared";
import {
  createReadingNavigationIntent,
  type ReadingNavigationIntent,
} from "@lumoralingo/shared/client-cache";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import type { CachedMobileReader } from "./ReadingCacheBoundary";

type Handoff = {
  targetSourceId: string;
  intent: ReadingNavigationIntent;
};

type ChapterNavigation = {
  targetSourceId: string;
  reader: Pick<
    CachedMobileReader,
    | "article"
    | "stateReady"
    | "learningStateReady"
    | "isLoading"
    | "isFetching"
    | "errorDescriptor"
  >;
  tocItems: EpubTocItem[];
  isReviewMode: boolean;
  isFocused: boolean;
  isSettled: boolean;
};

type ReadingNavigationFlow = {
  handoff: Handoff | null;
  prepareChapterNavigation: (navigation: ChapterNavigation) => void;
  retire: () => void;
};

const ReadingNavigationFlowContext =
  createContext<ReadingNavigationFlow | null>(null);

/** One in-memory handoff for this Stack, not for one replaceable chapter.
 * This owner never reads content, starts a timer, or cancels a cache demand. */
export function ReadingNavigationFlowProvider({
  children,
}: {
  children: ReactNode;
}) {
  const cache = getMobileClientCache();
  // This is the reading layout's focus, not the outgoing chapter's focus.
  const navigation = useNavigation();
  const { id, review_mode, review_item_id, resume, resume_nonce } =
    useGlobalSearchParams<{
      id?: string;
      review_mode?: string;
      review_item_id?: string;
      resume?: string;
      resume_nonce?: string;
    }>();
  const [handoff, setHandoff] = useState<Handoff | null>(null);
  // Imperative ownership only. Render/hook inputs always use the state above.
  const owner = useRef<{
    handoff: Handoff;
    isCurrent: () => boolean;
  } | null>(null);
  const mounted = useRef(false);

  const retire = useCallback(() => {
    owner.current?.handoff.intent.retire();
    owner.current = null;
    setHandoff(null);
  }, []);

  useLayoutEffect(() => {
    mounted.current = true;
    const app = AppState.addEventListener("change", (state) => {
      if (state !== "active") retire();
    });
    const unsubscribeCache = cache.subscribe((change) => {
      if (
        owner.current &&
        (!owner.current.isCurrent() ||
          change.kind === "scope" ||
          (change.scope === cache.getScope() &&
            change.mode !== "repair" &&
            (!change.domains || change.domains.includes("reading-core"))))
      ) {
        retire();
      }
    });
    const unsubscribeAuth = authService.subscribeAccessToken(() => {
      if (owner.current && !owner.current.isCurrent()) retire();
    });
    return () => {
      mounted.current = false;
      app.remove();
      unsubscribeCache();
      unsubscribeAuth();
      retire();
    };
  }, [cache, retire]);

  useFocusEffect(useCallback(() => retire, [retire]));

  const ordinaryEntry =
    !(review_mode === "content_review" && Boolean(review_item_id)) &&
    resume !== "1" &&
    !resume_nonce;
  useLayoutEffect(() => {
    if (
      owner.current &&
      (!ordinaryEntry || id !== owner.current.handoff.targetSourceId)
    ) {
      retire();
    }
    // Only destination changes trigger this check. Publishing a handoff while
    // the outgoing chapter is still mounted must not retire its replacement.
  }, [
    id,
    ordinaryEntry,
    resume,
    resume_nonce,
    retire,
    review_item_id,
    review_mode,
  ]);

  const prepareChapterNavigation = useCallback(
    ({
      targetSourceId,
      reader,
      tocItems,
      isReviewMode,
      isFocused,
      isSettled,
    }: ChapterNavigation) => {
      retire();
      const { article } = reader;
      if (
        !mounted.current ||
        !navigation.isFocused() ||
        AppState.currentState !== "active" ||
        !isFocused ||
        !isSettled ||
        isReviewMode ||
        !reader.stateReady ||
        !reader.learningStateReady ||
        reader.isLoading ||
        reader.isFetching ||
        reader.errorDescriptor ||
        article?.source_type !== "epub"
      ) {
        return;
      }

      const runtimeCurrent = authService.captureRuntimeGuard();
      const admission = cache.getAdmission();
      const isCurrent = () =>
        mounted.current &&
        navigation.isFocused() &&
        AppState.currentState === "active" &&
        runtimeCurrent() &&
        cache.getAdmission() === admission;
      // The normalized article preserves core_revision at runtime; older
      // ArticleDetail typing exposes only the metadata revision explicitly.
      const coreRevision = (article as { core_revision?: unknown })
        .core_revision;
      const revision = article.metadata.artifact_key ?? coreRevision;
      const intent = createReadingNavigationIntent({
        cache,
        previousSourceId: article.source_id,
        previousRevision: typeof revision === "string" ? revision : null,
        nextSourceId: getAdjacentNavigableEpubTocItems(
          tocItems,
          article.source_id,
        ).next?.sourceId,
        targetSourceId,
        isCurrent,
      });
      if (!intent) return;
      const next = { targetSourceId, intent };
      owner.current = { handoff: next, isCurrent };
      setHandoff(next);
    },
    [cache, navigation, retire],
  );

  const value = useMemo(
    () => ({ handoff, prepareChapterNavigation, retire }),
    [handoff, prepareChapterNavigation, retire],
  );
  return (
    <ReadingNavigationFlowContext.Provider value={value}>
      {children}
    </ReadingNavigationFlowContext.Provider>
  );
}

export function useReadingNavigationFlow() {
  const flow = useContext(ReadingNavigationFlowContext);
  if (!flow) throw new Error("Reading navigation requires its flow owner");
  return flow;
}

export function useReadingNavigationIntent(
  sourceId: string,
  ordinaryEntry: boolean,
): ReadingNavigationIntent | undefined {
  const flow = useContext(ReadingNavigationFlowContext);
  return ordinaryEntry && flow?.handoff?.targetSourceId === sourceId
    ? flow.handoff.intent
    : undefined;
}
