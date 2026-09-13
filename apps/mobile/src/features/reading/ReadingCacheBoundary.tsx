import React, {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useI18n } from "@lumoralingo/i18n/react";
import { authFetch, authService } from "@lumoralingo/api";
import {
  useCachedArticleReader,
  type ArticleReaderTrackingOwner,
  type ArticleDetail,
  type ReadingProgressDecisionHandle,
} from "@lumoralingo/shared";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { getApiBaseUrl } from "../../lib/platform-init";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { MobileReadingLoadState } from "./native/MobileReadingLoadState";
import { NativeReadingRenderer } from "./native/NativeReadingRenderer";
import { normalizeArticleNodes } from "./native/normalizeArticleNodes";
import { ReadingProgressConflictControls } from "./ReadingProgressConflictControls";

export type CachedMobileReader = ReturnType<typeof useCachedArticleReader>;
type Props = {
  sourceId: string;
  trackingOwner: ArticleReaderTrackingOwner;
  includeCollocationBootstrap: boolean;
  onBack: () => void;
  children: (reader: CachedMobileReader) => React.ReactNode;
};

/** Account/source changes unmount all interactive state, not just the Query.
 * The preview has no lookup, review-session, activity or progress callbacks. */
export function ReadingCacheBoundary(props: Props) {
  const cache = getMobileClientCache();
  const scope = useSyncExternalStore(
    useCallback((listener) => cache.subscribe(listener), [cache]),
    () => cache.getScope(),
    () => null,
  );
  return (
    <ScopedReadingCacheBoundary
      key={JSON.stringify([scope, props.sourceId, props.trackingOwner])}
      {...props}
    />
  );
}

function ScopedReadingCacheBoundary({
  sourceId,
  trackingOwner,
  includeCollocationBootstrap,
  onBack,
  children,
}: Props) {
  const { locale } = useI18n();
  const cache = getMobileClientCache();
  const reader = useCachedArticleReader(sourceId, {
    cache,
    request: authFetch,
    locale,
    trackingOwner,
    includeCollocationBootstrap,
    includeSentences: false,
  });
  if (reader.stateReady) return children(reader);
  if (!reader.article)
    return (
      <MobileReadingLoadState
        error={reader.errorDescriptor}
        isMigrationBlocked={reader.errorCode === "epub.migration.blocked"}
        onRetry={() => {
          void reader.refetch();
        }}
        onBack={onBack}
      />
    );
  return (
    <MobileReadingCachedPreview
      article={reader.article}
      failed={Boolean(reader.errorDescriptor)}
      conflict={reader.progressConflict}
      onBack={onBack}
      onRetry={() => {
        return reader.refetch();
      }}
    />
  );
}

/** Shared noninteractive presentation; mounting this starts no learning owner. */
export function MobileReadingCachedPreview({
  article,
  failed,
  onBack,
  onRetry,
  conflict,
}: {
  article: ArticleDetail;
  failed: boolean;
  onBack: () => void;
  onRetry: () => void | Promise<unknown>;
  conflict?: ReadingProgressDecisionHandle | null;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const nodes = useMemo(() => normalizeArticleNodes(article), [article]);
  const [accessToken, setAccessToken] = useState("");
  useEffect(() => {
    let active = true;
    const current = authService.captureRuntimeGuard();
    void authService
      .getAccessToken()
      .then((token) => {
        if (active && current()) setAccessToken(token ?? "");
      })
      .catch(() => {
        /* Token failure does not turn a cached preview into authority. */
      });
    return () => {
      active = false;
    };
  }, []);
  return (
    <SafeAreaView
      style={themedStyles.page}
      testID="mobile-reading-cached-preview"
    >
      <View style={themedStyles.header}>
        <TouchableOpacity
          accessibilityRole="button"
          onPress={onBack}
          style={themedStyles.back}
        >
          <Text style={themedStyles.action}>
            {t("reading:actions.backToLibrary")}
          </Text>
        </TouchableOpacity>
        <Text style={themedStyles.title} numberOfLines={1}>
          {article.title}
        </Text>
      </View>
      {conflict ? (
        <ReadingProgressConflictControls
          conflict={conflict}
          onResolved={onRetry}
        />
      ) : (
        <View
          style={themedStyles.status}
          accessibilityRole={failed ? "alert" : undefined}
        >
          {!failed && <ActivityIndicator color={colors.text.primary} />}
          <Text style={themedStyles.message}>
            {t(
              failed
                ? "reading:loadState.previewFailed"
                : "reading:loadState.previewWaiting",
            )}
          </Text>
          {failed && (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={t("reading:loadState.retryA11y")}
              onPress={onRetry}
              style={themedStyles.back}
            >
              <Text style={themedStyles.action}>
                {t("reading:actions.tryAgain")}
              </Text>
            </TouchableOpacity>
          )}
        </View>
      )}
      <NativeReadingRenderer
        nodes={nodes.nodes}
        sentenceToNodeIndex={nodes.sentenceToNodeIndex}
        sourceId={article.source_id}
        documentRevision={
          typeof article.metadata.artifact_key === "string"
            ? article.metadata.artifact_key
            : undefined
        }
        baseUrl={getApiBaseUrl()}
        accessToken={accessToken}
        showHighlights={false}
      />
    </SafeAreaView>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  page: { flex: 1, backgroundColor: colors.surface.canvas },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border.default,
  },
  back: { minHeight: 44, justifyContent: "center", paddingHorizontal: 8 },
  action: { color: colors.action.primaryBg, fontWeight: "600" },
  title: { flex: 1, color: colors.text.primary, fontSize: 16 },
  status: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 10,
    backgroundColor: colors.surface.card,
  },
  message: {
    flex: 1,
    color: colors.text.secondary,
    fontSize: 13,
    lineHeight: 19,
  },
}));
