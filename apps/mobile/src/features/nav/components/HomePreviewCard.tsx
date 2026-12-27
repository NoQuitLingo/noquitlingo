import { useI18n } from "@noquitlingo/i18n/react";
import { useStagedPreview } from "@noquitlingo/shared";
import { useEffect, type ReactNode } from "react";
import {
  NativeModules,
  Platform,
  StyleSheet,
  TouchableOpacity,
  View,
} from "react-native";
import { ChromeText as Text } from "../../../components/ui/ChromeText";
import Animated, {
  cancelAnimation,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { CoverCard } from "../../../components/nav/NavCards";
import { useActiveMobilePersistenceScopeKey } from "../../../lib/useActiveMobilePersistenceScopeKey";
import type { SourceCard } from "../navTypes";

let pdfEngineRequested = false;

const identity = (source: SourceCard) =>
  JSON.stringify([source.id, source.coverImage]);

export function HomePreviewCard({
  source,
  imageAuthToken,
  onOpenSource,
  resolveRenderCoverUri,
}: {
  source: SourceCard;
  imageAuthToken: string | null;
  onOpenSource: (source: SourceCard) => void;
  resolveRenderCoverUri: (uri?: string | null) => string | null;
}) {
  const { t } = useI18n();
  const scope = useActiveMobilePersistenceScopeKey();
  const { data, actions } = useStagedPreview(source, identity(source), scope);
  const showsPdf = data.shown.sourceType === "pdf" && !data.shown.isProblem;
  useEffect(() => {
    if (__DEV__ || Platform.OS !== "android" || !showsPdf || pdfEngineRequested)
      return;
    // Only initialize Chromium on idle after Home actually offers a PDF.
    // No WebView, account, book or credential is prepared in the background.
    const idle = requestIdleCallback(() => {
      if (pdfEngineRequested) return;
      pdfEngineRequested = true;
      NativeModules.NoQuitLingoPdfEngine?.prepare();
    });
    return () => cancelIdleCallback(idle);
  }, [showsPdf]);
  const layers = data.pending ? [data.shown, data.pending] : [data.shown];
  return (
    <View>
      {layers.map((item) => {
        const pending = identity(item) !== data.shownIdentity;
        const isComic =
          item.collectionId === "visual-reading" && item.sourceType === "comic";
        // Source summary supplies a comic's format as its subtitle.
        const comicSubtitle = isComic ? item.subtitle.trim().toUpperCase() : "";
        const formatBadge = /^(EPUB|ZIP|CBZ|CBR|RAR)$/.test(comicSubtitle)
          ? comicSubtitle
          : undefined;
        const showSubtitle =
          Boolean(item.subtitle.trim()) &&
          !formatBadge &&
          !(
            item.collectionId === "podcast" &&
            item.sourceType === "podcast" &&
            (item.subtitle === "Podcast channel" ||
              item.subtitle === t("navigation:dashboard.source.podcastChannel"))
          );
        return (
          <PreviewLayer
            key={identity(item)}
            pending={pending}
            transitioning={data.transitioning}
            onComplete={actions.complete}
          >
            <TouchableOpacity
              accessibilityLabel={t("navigation:dashboard.a11y.openSource", {
                title: item.title,
              })}
              accessibilityRole="button"
              activeOpacity={0.78}
              disabled={pending || data.transitioning || item.isProblem}
              onPress={() => onOpenSource(item)}
            >
              <CoverCard
                title={item.title}
                subtitle={item.subtitle}
                coverGlyph={item.coverGlyph}
                coverImage={resolveRenderCoverUri(item.coverImage) ?? undefined}
                imageAuthToken={imageAuthToken}
                toneIndex={item.toneIndex}
                typeLabel={item.sourceType.toUpperCase()}
                sourceType={item.sourceType}
                formatBadge={formatBadge}
                showTypeLabel={
                  !(
                    (item.collectionId === "podcast" &&
                      item.sourceType === "podcast") ||
                    (item.collectionId === "audiobook" &&
                      item.sourceType === "audiobook") ||
                    isComic
                  )
                }
                problemLabel={
                  item.isProblem
                    ? t("navigation:dashboard.source.failed")
                    : undefined
                }
                recyclingKey={item.id}
                showBorder={false}
                onCoverReady={pending ? actions.ready : actions.shownReady}
              />
              <View className="mt-2 min-h-[44px]">
                <Text
                  className="text-text-primary text-xs font-bold"
                  numberOfLines={2}
                >
                  {item.title}
                </Text>
                {showSubtitle ? (
                  <Text
                    className="text-text-muted text-[11px] mt-0.5"
                    numberOfLines={1}
                  >
                    {item.subtitle}
                  </Text>
                ) : null}
              </View>
            </TouchableOpacity>
          </PreviewLayer>
        );
      })}
    </View>
  );
}

function PreviewLayer({
  pending,
  transitioning,
  onComplete,
  children,
}: {
  pending: boolean;
  transitioning: boolean;
  onComplete: () => void;
  children: ReactNode;
}) {
  const opacity = useSharedValue(pending ? 0 : 1);
  const animatedStyle = useAnimatedStyle(() => ({ opacity: opacity.value }));

  useEffect(() => {
    if (!transitioning) {
      opacity.value = pending ? 0 : 1;
      return;
    }
    opacity.value = withTiming(
      pending ? 1 : 0,
      { duration: 240, reduceMotion: ReduceMotion.System },
      (finished) => {
        if (finished && pending) scheduleOnRN(onComplete);
      },
    );
    return () => cancelAnimation(opacity);
  }, [onComplete, opacity, pending, transitioning]);

  return (
    <Animated.View
      style={[pending ? styles.pending : undefined, animatedStyle]}
      pointerEvents={pending || transitioning ? "none" : "auto"}
      accessibilityElementsHidden={pending}
      importantForAccessibility={pending ? "no-hide-descendants" : "auto"}
    >
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  pending: { ...StyleSheet.absoluteFill },
});
