import { Image, Text, TouchableOpacity, View } from "react-native";
import {
  type SourceDiscoverItem,
  type SourceSubscriptionItem,
} from "@lumoralingo/api";
import { nativeWindFallbacks } from "../../../styles/nativeWindFallbacks";
import { colorTokens, rgbaToken } from "../../../styles/tokens";
import { buildSourceCoverImageSource } from "../sourceCoverImage";
import { resolveSourceListCoverUrl } from "../sourceCoverUrl";
import {
  formatModeLabel,
  formatSourceTypeLabel,
  getBookMonogram,
  getBookTone,
  getModeIcon,
} from "./SourcesScreen.helpers";
import { styles } from "./SourcesScreen.styles";

type DiscoverSourceCardProps = {
  item: SourceDiscoverItem;
  imageAuthToken: string | null;
  linkedSubscription?: SourceSubscriptionItem;
  pendingSubscribeSourceId: string | null;
  pendingUnsubscribeSubscriptionId: number | null;
  previewCoverUrls?: string[];
  sourceCount?: number | null;
  subscribed: boolean;
  onSubscribe: (sourceId: string) => void;
  onUnsubscribe: (subscriptionId: number) => void;
};

const COVER_STACK_LAYOUT = [
  {
    left: 24,
    top: 18,
    width: 76,
    height: 92,
    rotate: "-11deg",
    opacity: 0.92,
  },
  {
    left: 92,
    top: 6,
    width: 86,
    height: 102,
    rotate: "0deg",
    opacity: 1,
  },
  {
    left: 168,
    top: 18,
    width: 76,
    height: 92,
    rotate: "11deg",
    opacity: 0.92,
  },
] as const;

export function DiscoverSourceCard({
  item,
  imageAuthToken,
  linkedSubscription,
  pendingSubscribeSourceId,
  pendingUnsubscribeSubscriptionId,
  previewCoverUrls,
  sourceCount,
  subscribed,
  onSubscribe,
  onUnsubscribe,
}: DiscoverSourceCardProps) {
  const isSubscribePending = pendingSubscribeSourceId === item.source_id;
  const isUnsubscribePending =
    linkedSubscription !== undefined &&
    pendingUnsubscribeSubscriptionId === linkedSubscription.subscription_id;
  const isActionBusy = isSubscribePending || isUnsubscribePending;
  const modeOptions = (item.supports || []).filter(
    (mode) => mode && mode !== item.source_type,
  );
  const displayModes = [item.source_type, ...modeOptions]
    .filter((mode, index, list) => list.indexOf(mode) === index)
    .slice(0, 3);
  const tone = getBookTone(item.title);
  const coverImages = (
    previewCoverUrls?.length
      ? previewCoverUrls
      : [resolveSourceListCoverUrl(item)].filter(Boolean)
  ) as string[];
  const stackedCoverImages =
    coverImages.length >= 3
      ? coverImages.slice(0, 3)
      : coverImages.length === 2
        ? [coverImages[0], coverImages[1], undefined]
        : coverImages.length === 1
          ? [undefined, coverImages[0], undefined]
          : [];
  const glowStyle =
    item.source_type === "podcast"
      ? { backgroundColor: rgbaToken(colorTokens.action.infoBgRgb, 0.16) }
      : item.source_type === "audiobook"
        ? { backgroundColor: rgbaToken(colorTokens.status.warningRgb, 0.14) }
        : { backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.08) };

  return (
    <View style={styles.discoverDeckCard} className="p-5">
      <View style={[styles.discoverCardGlow, glowStyle]} />

      <View className="flex-row items-center justify-between">
        <View
          className="flex-row items-center"
          style={[styles.subtleBadge, styles.discoverSourceBadge]}
        >
          <Text className="text-[11px] font-semibold text-text-secondary">
            {formatSourceTypeLabel(item.source_type)}
          </Text>
        </View>
        <View
          className="flex-row items-center"
          style={[styles.subtleBadge, styles.discoverSourceBadge]}
        >
          <Text className="text-[11px] font-semibold text-text-secondary">
            {typeof sourceCount === "number"
              ? sourceCount.toLocaleString()
              : sourceCount === undefined
                ? "..."
                : "--"}
          </Text>
        </View>
      </View>

      <View className="mt-4 items-center">
        <Text className="text-[28px] leading-9 text-text-primary font-serif font-bold text-center">
          {item.title}
        </Text>
        <Text className="mt-2 text-sm leading-6 text-text-muted text-center">
          {item.summary || "No summary available."}
        </Text>
      </View>

      <View className="mt-5 flex-row items-start justify-center gap-5">
        {displayModes.map((mode) => {
          const ModeIcon = getModeIcon(mode);
          return (
            <View
              key={`${item.source_id}-${mode}`}
              className="items-center"
              style={{ width: 78 }}
            >
              <ModeIcon size={18} color={colorTokens.text.secondary} />
              <Text className="mt-1 text-[11px] text-text-secondary text-center font-medium">
                {formatModeLabel(mode)}
              </Text>
            </View>
          );
        })}
      </View>

      <TouchableOpacity
        className="mt-5 w-full rounded-xl px-4 py-3 items-center justify-center"
        style={subscribed ? styles.neutralBorderSurface : styles.tabPillActive}
        disabled={isActionBusy || (subscribed && !linkedSubscription)}
        onPress={() => {
          if (subscribed) {
            if (!linkedSubscription) return;
            onUnsubscribe(linkedSubscription.subscription_id);
            return;
          }
          onSubscribe(item.source_id);
        }}
      >
        <Text
          className={`text-sm font-semibold ${
            subscribed ? "text-text-secondary" : "text-text-inverse"
          }`}
        >
          {subscribed ? "Subscribed" : "Subscribe"}
        </Text>
      </TouchableOpacity>

      <View className="mt-6" style={styles.coverStackFrame}>
        {COVER_STACK_LAYOUT.map((card, coverIndex) => {
          const imageUrl = stackedCoverImages[coverIndex];
          return (
            <View
              key={`${item.source_id}-cover-${coverIndex}`}
              style={[
                styles.coverStackCard,
                {
                  left: card.left,
                  top: card.top,
                  width: card.width,
                  height: card.height,
                  opacity: card.opacity,
                  transform: [{ rotate: card.rotate }],
                  backgroundColor: tone.cover,
                },
              ]}
            >
              {imageUrl ? (
                <Image
                  source={buildSourceCoverImageSource(imageUrl, imageAuthToken)}
                  style={styles.coverMediaFill}
                  resizeMode="cover"
                />
              ) : (
                <>
                  <View
                    style={{
                      position: "absolute",
                      left: 0,
                      top: 0,
                      bottom: 0,
                      width: 10,
                      backgroundColor: tone.spine,
                    }}
                  />
                  <View
                    className="absolute left-3 right-2 top-3 rounded-md border px-2 py-2"
                    style={nativeWindFallbacks.whiteOverlay}
                  >
                    <Text
                      className="text-[9px] font-bold leading-3"
                      style={{ color: tone.text }}
                      numberOfLines={2}
                    >
                      {item.title}
                    </Text>
                  </View>
                </>
              )}
              <View style={styles.coverStackOverlay} />
              <Text
                className="absolute left-3 bottom-3 text-lg font-bold"
                style={{ color: tone.text }}
              >
                {getBookMonogram(item.title)}
              </Text>
            </View>
          );
        })}
      </View>
    </View>
  );
}
