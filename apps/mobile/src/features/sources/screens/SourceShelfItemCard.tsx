import { memo, useCallback, useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import type { SourceShelfItem, SourceType } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import { CachedCoverImage } from "../../../components/CachedCoverImage";
import {
  GeneratedCover,
  getGeneratedCoverKind,
  getGeneratedCoverLabel,
} from "../../../components/GeneratedCover";
import { motionTokens } from "../../../styles/tokens";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { buildSourceCoverImageSource } from "../sourceCoverImage";
import { resolveSourceListCoverUrl } from "../sourceCoverUrl";
import {
  formatShelfItemTime,
  getBookMonogram,
  getShelfIndexPresentation,
} from "./SourcesScreen.helpers";
import { styles } from "./SourcesScreen.styles";
import { SourceShelfSkeletonCard } from "./SourceShelfSkeleton";

/** Key by item/cover identity so recycled cells reset atomically. The placeholder
 * covers metadata too: a cold filter reveals the cover and title in one fade. */
export const SourceShelfItemCard = memo(function SourceShelfItemCard({
  activeSourceType,
  imageAuthToken,
  item,
  onSelectItem,
}: {
  activeSourceType?: SourceType;
  imageAuthToken: string | null;
  item: SourceShelfItem;
  onSelectItem: (item: SourceShelfItem) => void;
}) {
  const themedStyles = useThemedStyles(styles);
  const { colors } = useMobileTheme();
  const { formatter, t } = useI18n();
  const coverImageUrl = resolveSourceListCoverUrl(item);
  const coverImageSource = buildSourceCoverImageSource(
    coverImageUrl,
    imageAuthToken,
    { accessTokenQueryFallback: false },
  );
  const [displayed, setDisplayed] = useState(false);
  const [settled, setSettled] = useState(!coverImageSource);
  const placeholderOpacity = useSharedValue(coverImageSource ? 1 : 0);
  const placeholderStyle = useAnimatedStyle(() => ({
    opacity: placeholderOpacity.value,
  }));
  const handleDisplay = useCallback(() => {
    setDisplayed(true);
    setSettled(true);
  }, []);
  const handleSettled = useCallback(() => setSettled(true), []);

  useEffect(() => {
    if (!settled) return;
    // The sized image stays mounted under an opaque, full-card skeleton. Never
    // hide the image with display:none or start a separate title/image fade.
    placeholderOpacity.value = withTiming(0, {
      duration: motionTokens.duration.standard,
      easing: Easing.out(Easing.cubic),
      reduceMotion: ReduceMotion.System,
    });
    return () => cancelAnimation(placeholderOpacity);
  }, [placeholderOpacity, settled]);

  const generatedCoverKind =
    activeSourceType === "audiobook"
      ? "audio"
      : activeSourceType === "visual-reading"
        ? "comic"
        : item.source_format?.trim().toLowerCase() === "pdf"
          ? "pdf"
          : getGeneratedCoverKind(activeSourceType);
  const indexState = getShelfIndexPresentation(item, { formatter, t });

  return (
    <View style={themedStyles.libraryGridCell}>
      <Pressable
        accessibilityLabel={t(
          activeSourceType === "visual-reading"
            ? "sources:library.a11y.openItem"
            : "sources:library.a11y.openItemDetails",
          { title: item.title },
        )}
        accessibilityRole="button"
        onPress={() => onSelectItem(item)}
        style={themedStyles.libraryItemShell}
      >
        <View
          className="overflow-hidden rounded-[14px] border"
          style={[
            themedStyles.libraryItemCover,
            { backgroundColor: colors.surface.subtle },
          ]}
        >
          {!coverImageSource || (settled && !displayed) ? (
            <GeneratedCover
              glyph={getBookMonogram(item.title)}
              kind={generatedCoverKind}
              label={getGeneratedCoverLabel(generatedCoverKind, t)}
              title={item.title}
            />
          ) : null}
          {coverImageSource ? (
            <CachedCoverImage
              source={coverImageSource}
              style={StyleSheet.absoluteFill}
              contentFit="cover"
              recyclingKey={coverImageUrl}
              transition={0}
              onDisplay={handleDisplay}
              onSettled={handleSettled}
            />
          ) : null}
          {indexState ? (
            <View
              accessibilityLabel={t("sources:library.index.statusA11y", {
                status: indexState.label,
              })}
              style={[
                themedStyles.libraryStatusBadge,
                indexState.tone === "warning"
                  ? themedStyles.libraryStatusBadgeWarning
                  : indexState.tone === "info"
                    ? themedStyles.libraryStatusBadgeInfo
                    : themedStyles.libraryStatusBadgeMuted,
              ]}
            >
              <Text
                style={themedStyles.libraryStatusBadgeText}
                numberOfLines={1}
              >
                {indexState.label}
              </Text>
              {indexState.progressLabel ? (
                <Text
                  style={themedStyles.libraryStatusBadgeText}
                  numberOfLines={1}
                >
                  {indexState.progressLabel}
                </Text>
              ) : null}
            </View>
          ) : null}
        </View>
        <View style={themedStyles.libraryItemMetadata}>
          <Text style={themedStyles.libraryItemTitle} numberOfLines={2}>
            {item.title}
          </Text>
          <Text style={themedStyles.libraryItemTime}>
            {formatShelfItemTime(item, { formatter, t })}
          </Text>
          {indexState ? (
            <Text style={themedStyles.libraryStatusHint} numberOfLines={2}>
              {indexState.detail}
            </Text>
          ) : null}
        </View>
        <Animated.View
          testID="source-shelf-card-placeholder"
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[themedStyles.libraryItemPlaceholder, placeholderStyle]}
        >
          <SourceShelfSkeletonCard />
        </Animated.View>
      </Pressable>
    </View>
  );
});
