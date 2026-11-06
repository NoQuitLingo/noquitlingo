import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  AppState,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { StyledPressable } from "../../../components/ui/StyledPressable";
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import type { SourceShelfItem, SourceType } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import { CachedCoverImage } from "../../../components/CachedCoverImage";
import { LibraryCoverMenu } from "../../../components/library/LibraryCoverMenu";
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
import { SourceShelfSkeletonCover } from "./SourceShelfSkeleton";
import {
  markStartupPhase,
  STARTUP_TIMELINE_ENABLED,
} from "../../diagnostics/startupTimeline";

import {
  getBookCoverIdentity,
  type CoverArtwork,
} from "../components/bookModeLayout";
import {
  focusBookControl,
  type BookCoverRegistry,
} from "../components/bookCoverAnchor";

type SourceShelfItemCardProps = {
  coverRegistry?: BookCoverRegistry;
  artworkHidden?: boolean;
  activeSourceType?: SourceType;
  imageAuthToken: string | null;
  item: SourceShelfItem;
  isMenuOpen?: boolean;
  onToggleMenu?: (itemId: number | null) => void;
  onRequestRemove?: (item: SourceShelfItem) => void;
  onSelectItem: (item: SourceShelfItem) => void;
};

/** LegendList can reuse the outer card component across source shelves. Remount
 * the native image and readiness state together when its identity changes, so
 * the previous bitmap cannot survive while the next item loads. */
export const SourceShelfItemCard = memo(function SourceShelfItemCard(
  props: SourceShelfItemCardProps,
) {
  return (
    <SourceShelfItemCardContent
      key={getBookCoverIdentity(props.item, props.activeSourceType)}
      {...props}
    />
  );
});

type SourceShelfCoverArtworkProps = Pick<
  SourceShelfItemCardProps,
  "activeSourceType" | "imageAuthToken" | "item" | "artworkHidden"
> & {
  artworkRef: RefObject<CoverArtwork | null>;
  placeholderBaseStyle: StyleProp<ViewStyle>;
};

/** Image acknowledgments belong to the artwork, not the card's metadata,
 * status and controls. Keep the registry's live artwork reader in sync without
 * making each decoded cover rebuild its whole card. */
function SourceShelfCoverArtwork({
  activeSourceType,
  imageAuthToken,
  item,
  artworkHidden = false,
  artworkRef,
  placeholderBaseStyle,
}: SourceShelfCoverArtworkProps) {
  const reducedMotion = useReducedMotion();
  const { t } = useI18n();
  const coverImageUrl = resolveSourceListCoverUrl(item);
  const coverImageSource = buildSourceCoverImageSource(
    coverImageUrl,
    imageAuthToken,
    { accessTokenQueryFallback: false },
  );
  const [displayed, setDisplayed] = useState(false);
  const [settled, setSettled] = useState(!coverImageSource);
  artworkRef.current = displayed ? "image" : settled ? "generated" : null;
  const placeholderOpacity = useSharedValue(1);
  const placeholderStyle = useAnimatedStyle(() => ({
    opacity: placeholderOpacity.value,
  }));
  const handleDisplay = useCallback(() => {
    if (activeSourceType === "reading")
      markStartupPhase("books-artwork-display");
    setDisplayed(true);
    setSettled(true);
  }, [activeSourceType]);
  const handleSettled = useCallback(() => setSettled(true), []);
  const handleUnavailable = useCallback(() => {
    setDisplayed(false);
    setSettled(true);
  }, []);

  useEffect(() => {
    if (!settled) return;
    // Retire the backing skeleton after display/terminal acknowledgment. It
    // sits behind the image: a busy JS thread must not conceal a bitmap that
    // native decoding has already presented. Generated covers still fade here.
    placeholderOpacity.value = withTiming(0, {
      duration: motionTokens.duration.standard,
      easing: Easing.out(Easing.cubic),
      reduceMotion: ReduceMotion.System,
    });
    const subscription = AppState.addEventListener("change", () => {
      // Fabric can restore initial native props after background retention.
      cancelAnimation(placeholderOpacity);
      placeholderOpacity.value = 0;
    });
    return () => {
      subscription.remove();
      cancelAnimation(placeholderOpacity);
    };
  }, [placeholderOpacity, settled]);

  const generatedCoverKind =
    activeSourceType === "audiobook"
      ? "audio"
      : activeSourceType === "visual-reading"
        ? "comic"
        : item.source_format?.trim().toLowerCase() === "pdf"
          ? "pdf"
          : getGeneratedCoverKind(activeSourceType);

  return (
    <View style={[StyleSheet.absoluteFill, { opacity: artworkHidden ? 0 : 1 }]}>
      {!coverImageSource || (settled && !displayed) ? (
        <GeneratedCover
          maxFontSizeMultiplier={1}
          glyph={getBookMonogram(item.title)}
          kind={generatedCoverKind}
          label={getGeneratedCoverLabel(generatedCoverKind, t)}
          title={item.title}
        />
      ) : null}
      <Animated.View
        testID="source-shelf-cover-placeholder"
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[placeholderBaseStyle, placeholderStyle]}
      >
        <SourceShelfSkeletonCover animated={!settled && !artworkHidden} />
      </Animated.View>
      {coverImageSource ? (
        <CachedCoverImage
          source={coverImageSource}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          recyclingKey={coverImageUrl}
          transition={reducedMotion ? 0 : motionTokens.duration.standard}
          onDisplay={handleDisplay}
          onSettled={handleSettled}
          onUnavailable={handleUnavailable}
        />
      ) : null}
    </View>
  );
}

function SourceShelfItemCardContent({
  coverRegistry,
  artworkHidden = false,
  activeSourceType,
  imageAuthToken,
  item,
  isMenuOpen = false,
  onToggleMenu,
  onRequestRemove,
  onSelectItem,
}: SourceShelfItemCardProps) {
  const themedStyles = useThemedStyles(styles);
  const { colors } = useMobileTheme();
  const { formatter, t } = useI18n();
  const coverRef = useRef<View>(null);
  const cardRef = useRef<View>(null);
  const artworkRef = useRef<CoverArtwork | null>(null);
  const identity = getBookCoverIdentity(item, activeSourceType);
  useLayoutEffect(() => {
    const view = coverRef.current;
    if (!view || !coverRegistry) return;
    return coverRegistry.register({
      itemId: item.item_db_id,
      identity,
      view,
      artwork: () => artworkRef.current,
      focus: () => focusBookControl(cardRef.current),
    });
  }, [coverRegistry, identity, item.item_db_id]);
  const indexState = getShelfIndexPresentation(item, { formatter, t });
  const canRemove =
    Boolean(onRequestRemove && onToggleMenu) &&
    item.item_type === "book" &&
    typeof item.item_id === "string" &&
    Boolean(item.item_id.trim()) &&
    item.source_format?.trim().toLowerCase() !== "plain_text";

  return (
    <View
      style={themedStyles.libraryGridCell}
      onLayout={
        STARTUP_TIMELINE_ENABLED && activeSourceType === "reading"
          ? () => markStartupPhase("books-card-layout")
          : undefined
      }
    >
      <StyledPressable
        ref={cardRef}
        accessibilityLabel={t(
          activeSourceType === "visual-reading"
            ? "sources:library.a11y.openItem"
            : "sources:library.a11y.openItemDetails",
          { title: item.title },
        )}
        accessibilityRole="button"
        onPress={() => onSelectItem(item)}
        style={({ pressed }) => [
          themedStyles.libraryItemShell,
          { opacity: pressed ? 0.84 : 1 },
        ]}
      >
        <View testID="source-shelf-card-content">
          <View
            ref={coverRef}
            collapsable={false}
            testID="source-shelf-card-cover"
            className="overflow-hidden rounded-[14px] border"
            style={[
              themedStyles.libraryItemCover,
              { backgroundColor: colors.surface.subtle },
            ]}
          >
            <SourceShelfCoverArtwork
              activeSourceType={activeSourceType}
              imageAuthToken={imageAuthToken}
              item={item}
              artworkHidden={artworkHidden}
              artworkRef={artworkRef}
              placeholderBaseStyle={themedStyles.libraryItemPlaceholder}
            />
            {indexState ? (
              <View
                accessibilityLabel={t("sources:library.index.statusA11y", {
                  status: indexState.label,
                })}
                style={[
                  themedStyles.libraryStatusBadge,
                  canRemove && themedStyles.libraryStatusBadgeWithMenu,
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
        </View>
      </StyledPressable>
      {canRemove && onToggleMenu && onRequestRemove ? (
        <LibraryCoverMenu
          expanded={isMenuOpen}
          optionsLabel={t("sources:library.bookOverlay.options", {
            title: item.title,
          })}
          removeLabel={t("content:libraryRemoval.a11y", { title: item.title })}
          onToggle={() => onToggleMenu(isMenuOpen ? null : item.item_db_id)}
          onRemove={() => onRequestRemove(item)}
        />
      ) : null}
    </View>
  );
}
