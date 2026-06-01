import { ActivityIndicator, Image, ScrollView, Text, TouchableOpacity, View } from "react-native";
import {
  ArrowLeft,
  BookOpen,
  Headphones,
  Radio,
} from "lucide-react-native";
import {
  type ItunesSearchResult,
  type SourceDiscoverItem,
} from "@lumoralingo/api";

import { nativeWindFallbacks } from "../../../styles/nativeWindFallbacks";
import { colorTokens } from "../../../styles/tokens";
import {
  buildImageSource,
  PODCAST_SOURCE_ENTRY_PATH,
  withTone,
} from "../../../utils/navHelpers";
import { type DiscoverMarqueeItem } from "../navTypes";

const COLOR_ICON_PRIMARY = colorTokens.text.primary;
const COLOR_ICON_MUTED = colorTokens.text.secondary;

export function DiscoverRailSection({
  isNoHistoryDiscoverRailActive,
  onCloseDiscoverRail,
  subscribeError,
  discoverErrorMessage,
  discoverLoading,
  discoverRows,
  discoverCardWidth,
  activeDiscoverCardKey,
  setActiveDiscoverCardKey,
  resolveRenderCoverUri,
  subscribePending,
  subscribeDiscoverSource,
  subscribePodcastSource,
  openPath,
}: {
  isNoHistoryDiscoverRailActive: boolean;
  onCloseDiscoverRail: () => void;
  subscribeError: string | null;
  discoverErrorMessage?: string | null;
  discoverLoading: boolean;
  discoverRows: DiscoverMarqueeItem[][];
  discoverCardWidth: number;
  activeDiscoverCardKey: string | null;
  setActiveDiscoverCardKey: (
    updater: (prev: string | null) => string | null,
  ) => void;
  resolveRenderCoverUri: (uri?: string) => string | undefined;
  subscribePending: Record<string, boolean>;
  subscribeDiscoverSource: (item: SourceDiscoverItem) => Promise<void>;
  subscribePodcastSource: (item: ItunesSearchResult) => Promise<void>;
  openPath: (path: string, origin?: string) => void;
}) {
  return (
    <>
      {isNoHistoryDiscoverRailActive ? (
        <TouchableOpacity
          className="mt-2 self-start rounded-full border border-border-default bg-surface-raised px-3 py-1.5 flex-row items-center"
          style={nativeWindFallbacks.borderDefault}
          onPress={onCloseDiscoverRail}
        >
          <ArrowLeft size={13} color={COLOR_ICON_MUTED} />
          <Text className="text-text-secondary text-[11px] font-bold ml-1.5">
            Back to quick start
          </Text>
        </TouchableOpacity>
      ) : null}

      <View className="mb-4 mt-4">
        <View
          className="self-start rounded-full border border-border-default bg-surface-raised px-3 py-1"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-text-muted text-[10px] uppercase font-bold">
            Start Here
          </Text>
        </View>
        <Text className="text-text-primary text-2xl font-bold tracking-tight mt-3">
          Subscribe and begin.
        </Text>
        <Text className="text-text-muted text-xs mt-2">
          Swipe rows to preview sources and add them in one tap.
        </Text>
      </View>

      {subscribeError || discoverErrorMessage ? (
        <View
          className="mb-3 rounded-2xl border px-3 py-2"
          style={nativeWindFallbacks.warningSubtle}
        >
          <Text className="text-status-warning-fg text-xs">
            {subscribeError || discoverErrorMessage}
          </Text>
        </View>
      ) : null}

      {discoverLoading && discoverRows.length === 0 ? (
        <View
          className="rounded-2xl border border-dashed border-border-default bg-surface-raised px-4 py-8 items-center"
          style={nativeWindFallbacks.borderDefault}
        >
          <ActivityIndicator size="small" color={COLOR_ICON_PRIMARY} />
          <Text className="text-text-muted text-xs mt-2">
            Loading discovery highlights...
          </Text>
        </View>
      ) : discoverRows.length > 0 ? (
        <View className="gap-2">
          {discoverRows.map((row, rowIndex) => (
            <ScrollView
              key={`discover-row-${rowIndex}`}
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ paddingRight: 8 }}
            >
              {row.map((item, index) => {
                const tone = withTone(rowIndex + index);
                const isPodcast = item.sourceType === "podcast";
                const isSubscribing = subscribePending[item.key] || false;
                const cardKey = `${item.key}-${rowIndex}-${index}`;
                const isExpanded = activeDiscoverCardKey === cardKey;
                const coverUri = resolveRenderCoverUri(item.coverImage);
                const imageSource = coverUri ? buildImageSource(coverUri) : null;
                const canSubscribe =
                  item.payload.kind === "discover"
                    ? true
                    : Boolean((item.payload.item.rss_url || "").trim());

                return (
                  <View
                    key={cardKey}
                    className="mr-3 rounded-2xl border border-border-subtle bg-surface-card overflow-hidden"
                    style={[
                      nativeWindFallbacks.borderSubtle,
                      { width: discoverCardWidth },
                    ]}
                  >
                    <View
                      className="absolute -right-8 -top-8 h-24 w-24 rounded-full"
                      style={{ backgroundColor: tone.orb }}
                    />

                    <View className="px-3 pt-3 pb-3">
                      <View
                        className="absolute right-3 top-3 rounded-full border border-border-default bg-surface-raised px-2 py-1"
                        style={nativeWindFallbacks.borderDefault}
                      >
                        <Text className="text-text-secondary text-[9px] font-bold uppercase">
                          {isPodcast ? "Channel" : "Source"}
                        </Text>
                      </View>

                      {imageSource ? (
                        <Image
                          source={imageSource}
                          resizeMode="cover"
                          className={
                            isPodcast
                              ? "h-14 w-14 rounded-xl"
                              : "h-20 w-14 rounded-lg"
                          }
                        />
                      ) : (
                        <View
                          className={
                            isPodcast
                              ? "h-14 w-14 rounded-xl bg-surface-raised items-center justify-center"
                              : "h-20 w-14 rounded-lg bg-surface-raised items-center justify-center"
                          }
                        >
                          {item.sourceType === "podcast" ? (
                            <Radio size={18} color={COLOR_ICON_MUTED} />
                          ) : item.sourceType === "audiobook" ? (
                            <Headphones size={18} color={COLOR_ICON_MUTED} />
                          ) : (
                            <BookOpen size={18} color={COLOR_ICON_MUTED} />
                          )}
                        </View>
                      )}

                      <View className="mt-3 min-h-[72px]">
                        <Text
                          className="text-text-muted text-[10px] uppercase font-bold"
                          numberOfLines={1}
                        >
                          {item.subtitle}
                        </Text>
                        <Text
                          className="text-text-primary text-sm font-bold mt-1"
                          numberOfLines={2}
                        >
                          {item.title}
                        </Text>
                        <Text
                          className="text-text-muted text-[11px] mt-1"
                          numberOfLines={2}
                        >
                          {item.meta}
                        </Text>
                      </View>

                      <TouchableOpacity
                        className="self-start mt-1 rounded-full border border-border-default bg-surface-raised px-2.5 py-1"
                        style={nativeWindFallbacks.borderDefault}
                        onPress={() => {
                          setActiveDiscoverCardKey((prev) =>
                            prev === cardKey ? null : cardKey,
                          );
                        }}
                      >
                        <Text className="text-text-secondary text-[10px] font-bold uppercase">
                          {isExpanded ? "Hide details" : "Details"}
                        </Text>
                      </TouchableOpacity>

                      {isExpanded ? (
                        <View
                          className="mt-2 rounded-xl border border-border-default bg-surface-raised px-2.5 py-2"
                          style={nativeWindFallbacks.borderDefault}
                        >
                          <Text
                            className="text-text-muted text-[11px] leading-4"
                            numberOfLines={3}
                          >
                            {item.summary}
                          </Text>

                          {item.supports && item.supports.length > 0 ? (
                            <View className="flex-row mt-2">
                              {item.supports.slice(0, 2).map((mode) => (
                                <View
                                  key={`${item.key}-${mode}`}
                                  className="mr-1 rounded-full border px-2 py-0.5"
                                  style={nativeWindFallbacks.primarySubtle}
                                >
                                  <Text className="text-action-primary-bg text-[9px] font-bold uppercase">
                                    {mode}
                                  </Text>
                                </View>
                              ))}
                            </View>
                          ) : null}

                          <TouchableOpacity
                            className="self-start mt-2 rounded-full border border-border-default bg-surface-card px-2.5 py-1"
                            style={nativeWindFallbacks.borderDefault}
                            onPress={() => {
                              if (item.sourceType === "podcast") {
                                openPath(
                                  PODCAST_SOURCE_ENTRY_PATH,
                                  "discover_details",
                                );
                                return;
                              }
                              openPath(
                                `/sources?tab=discover&source_type=${item.sourceType}`,
                                "discover_details",
                              );
                            }}
                          >
                            <Text className="text-text-secondary text-[10px] font-bold uppercase">
                              {item.sourceType === "podcast"
                                ? "Open Podcast"
                                : "Open Sources"}
                            </Text>
                          </TouchableOpacity>
                        </View>
                      ) : null}

                      <TouchableOpacity
                        className="mt-2 self-start rounded-full border border-border-default bg-surface-raised px-3 py-1.5"
                        style={nativeWindFallbacks.borderDefault}
                        disabled={!canSubscribe || item.isSubscribed || isSubscribing}
                        onPress={() => {
                          if (item.payload.kind === "discover") {
                            void subscribeDiscoverSource(item.payload.item);
                          } else {
                            void subscribePodcastSource(item.payload.item);
                          }
                        }}
                      >
                        <Text className="text-text-secondary text-[10px] font-bold uppercase">
                          {!canSubscribe
                            ? "Unavailable"
                            : item.isSubscribed
                              ? "Subscribed"
                              : isSubscribing
                                ? "Subscribing"
                                : item.payload.kind === "podcast"
                                  ? "Follow"
                                  : "Subscribe"}
                        </Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                );
              })}
            </ScrollView>
          ))}
        </View>
      ) : (
        <View
          className="rounded-2xl border border-dashed border-border-default bg-surface-raised px-4 py-8 items-center"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-text-muted text-xs text-center">
            No sources available right now. Please refresh and try again.
          </Text>
        </View>
      )}
    </>
  );
}
