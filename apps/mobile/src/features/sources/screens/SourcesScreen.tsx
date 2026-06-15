import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import {
  authService,
  type LocalSourceLibrarySource,
  type SourceDownloadItem,
  type SourceShelfItem,
  type SourceType,
  sourcesApi,
} from "@lumoralingo/api";
import { Image } from "expo-image";
import { BookOpen, ChevronLeft, Headphones, Images, Target } from "lucide-react-native";

import { mapBackendRouteToMobile } from "../../../utils/mobileRouteMapper";
import { trackEvent, trackScreenView } from "../../../utils/analyticsTracker";
import { surfaceStyles } from "../../../styles/surfaces";
import { colorTokens, rgbaToken } from "../../../styles/tokens";
import { buildSourceCoverImageSource } from "../sourceCoverImage";
import { resolveSourceListCoverUrl } from "../sourceCoverUrl";
import { SourceSelectorCard } from "./SourceSelectorCard";
import { SourceShelfGrid } from "./SourceShelfGrid";
import { styles } from "./SourcesScreen.styles";
import {
  formatModeLabel,
  formatShelfItemTime,
  getBookMonogram,
  getBookTone,
  getCapabilityRank,
  getFallbackIcon,
  isBuiltinLocalSource,
} from "./SourcesScreen.helpers";
import {
  EmptySourcesPrompt,
  LoadingSourcesCard,
  SourcesBackButton,
  SourcesMessageBanner,
  SourcesPageTitle,
} from "./SourcesScreenParts";

const getModeDescription = (mode: string) => {
  if (mode === "reading") return "Open the local reading workspace for this book.";
  if (mode === "sentence_study") return "Study this book through sentence-level practice.";
  if (mode === "visual_reading") return "Open the visual reader with saved page progress.";
  if (mode === "audiobook_casual") return "Listen casually from the audiobook player.";
  if (mode === "audiobook_timeline") return "Study the audiobook with timeline subtitles.";
  return "Open this item in the selected learning mode.";
};

const getModeIcon = (mode: string) => {
  if (mode === "sentence_study") return Target;
  if (mode.startsWith("audiobook")) return Headphones;
  if (mode === "visual_reading") return Images;
  return BookOpen;
};

const formatSourceTypeLabel = (sourceType?: SourceType) => {
  if (sourceType === "audiobook") return "Audio";
  if (sourceType === "visual-reading") return "Comics";
  return "Books";
};

function SourceShelfDetail({
  activeSourceType,
  download,
  imageAuthToken,
  item,
  onBack,
  onOpenItem,
}: {
  activeSourceType?: SourceType;
  download: SourceDownloadItem | null;
  imageAuthToken: string | null;
  item: SourceShelfItem;
  onBack: () => void;
  onOpenItem: (itemDbId: number, mode: string) => void;
}) {
  const tone = getBookTone(item.title);
  const coverImageUrl = resolveSourceListCoverUrl(item);
  const CoverFallbackIcon = getFallbackIcon(activeSourceType);
  const modes = Object.entries(item.mode_capabilities ?? {})
    .sort((a, b) => {
      const rankDiff = getCapabilityRank(b[1]) - getCapabilityRank(a[1]);
      if (rankDiff !== 0) return rankDiff;
      return a[0].localeCompare(b[0]);
    })
    .filter(([, capability]) => capability !== "unsupported");

  return (
    <ScrollView
      contentContainerStyle={sourceDetailStyles.content}
      showsVerticalScrollIndicator={false}
    >
      <Pressable
        accessibilityLabel="Back to Library"
        accessibilityRole="button"
        onPress={onBack}
        style={sourceDetailStyles.backButton}
      >
        <ChevronLeft size={16} color={colorTokens.text.primary} />
        <Text style={sourceDetailStyles.backButtonText}>Back to Library</Text>
      </Pressable>

      <View style={sourceDetailStyles.heroRow}>
        <View
          className="overflow-hidden rounded-[16px] border"
          style={[sourceDetailStyles.cover, { backgroundColor: tone.cover }]}
        >
          {coverImageUrl ? (
            <Image
              source={buildSourceCoverImageSource(coverImageUrl, imageAuthToken)}
              style={sourceDetailStyles.coverMedia}
              contentFit="cover"
              cachePolicy="memory-disk"
            />
          ) : (
            <View style={sourceDetailStyles.coverFallbackPanel}>
              <CoverFallbackIcon size={22} color={tone.text} />
              <Text style={[sourceDetailStyles.coverFallbackTitle, { color: tone.text }]} numberOfLines={3}>
                {item.title}
              </Text>
            </View>
          )}
          <View style={sourceDetailStyles.coverWash} />
          <Text style={[sourceDetailStyles.coverGlyph, { color: tone.text }]}>
            {getBookMonogram(item.title)}
          </Text>
        </View>

        <View style={sourceDetailStyles.heroText}>
          <Text style={sourceDetailStyles.typePill}>{formatSourceTypeLabel(activeSourceType)}</Text>
          <Text style={sourceDetailStyles.title} numberOfLines={4}>
            {item.title}
          </Text>
          <Text style={sourceDetailStyles.subtitle}>{formatShelfItemTime(item, download)}</Text>
        </View>
      </View>

      <View style={sourceDetailStyles.sectionHeaderRow}>
        <Text style={sourceDetailStyles.sectionTitle}>Study Modes</Text>
        <Text style={sourceDetailStyles.sectionMeta}>Select to start</Text>
      </View>

      <View style={sourceDetailStyles.modeList}>
        {modes.length > 0 ? (
          modes.map(([mode, capability]) => {
            const ModeIcon = getModeIcon(mode);
            return (
              <Pressable
                key={mode}
                accessibilityRole="button"
                onPress={() => onOpenItem(item.item_db_id, mode)}
                style={[
                  sourceDetailStyles.modeCard,
                  capability === "native" ? sourceDetailStyles.modeCardNative : null,
                ]}
              >
                <View style={sourceDetailStyles.modeIconWrap}>
                  <ModeIcon size={18} color={colorTokens.text.primary} />
                </View>
                <View style={sourceDetailStyles.modeTextBlock}>
                  <Text style={sourceDetailStyles.modeTitle}>{formatModeLabel(mode)}</Text>
                  <Text style={sourceDetailStyles.modeDescription} numberOfLines={2}>
                    {getModeDescription(mode)}
                  </Text>
                </View>
              </Pressable>
            );
          })
        ) : (
          <View style={sourceDetailStyles.emptyModeCard}>
            <Text style={sourceDetailStyles.modeDescription}>No available mode.</Text>
          </View>
        )}
      </View>
    </ScrollView>
  );
}

const sourceDetailStyles = StyleSheet.create({
  backButton: {
    alignItems: "center",
    alignSelf: "flex-start",
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.96),
    borderColor: colorTokens.border.default,
    borderRadius: 999,
    borderWidth: 1,
    flexDirection: "row",
    gap: 6,
    minHeight: 38,
    paddingHorizontal: 14,
  },
  backButtonText: {
    color: colorTokens.text.primary,
    fontSize: 13,
    fontWeight: "700",
  },
  content: {
    paddingBottom: 140,
    paddingHorizontal: 16,
    paddingTop: 16,
  },
  cover: {
    aspectRatio: 2 / 3,
    borderColor: rgbaToken(colorTokens.surface.subtleRgb, 0.86),
    width: 128,
  },
  coverFallbackPanel: {
    alignItems: "center",
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.78),
    borderColor: rgbaToken(colorTokens.overlay.whiteRgb, 0.28),
    borderRadius: 14,
    borderWidth: 1,
    left: 14,
    paddingHorizontal: 10,
    paddingVertical: 12,
    position: "absolute",
    right: 14,
    top: 28,
  },
  coverFallbackTitle: {
    fontSize: 11,
    fontWeight: "700",
    lineHeight: 15,
    marginTop: 8,
    textAlign: "center",
  },
  coverGlyph: {
    bottom: 12,
    fontSize: 20,
    fontWeight: "800",
    left: 12,
    position: "absolute",
  },
  coverMedia: {
    height: "100%",
    width: "100%",
  },
  coverWash: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.14),
  },
  emptyModeCard: {
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.96),
    borderColor: colorTokens.border.default,
    borderRadius: 18,
    borderWidth: 1,
    padding: 14,
  },
  heroRow: {
    flexDirection: "row",
    gap: 16,
    marginTop: 22,
  },
  heroText: {
    flex: 1,
    justifyContent: "center",
    minWidth: 0,
  },
  modeCard: {
    alignItems: "center",
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.97),
    borderColor: colorTokens.border.default,
    borderRadius: 18,
    borderWidth: 1,
    flexDirection: "row",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 14,
  },
  modeCardNative: {
    borderColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.26),
    backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.08),
  },
  modeDescription: {
    color: colorTokens.text.muted,
    fontSize: 12,
    lineHeight: 17,
    marginTop: 2,
  },
  modeIconWrap: {
    alignItems: "center",
    backgroundColor: colorTokens.surface.canvas,
    borderRadius: 999,
    height: 38,
    justifyContent: "center",
    width: 38,
  },
  modeList: {
    gap: 10,
  },
  modeTextBlock: {
    flex: 1,
    minWidth: 0,
  },
  modeTitle: {
    color: colorTokens.text.primary,
    fontSize: 15,
    fontWeight: "800",
  },
  sectionHeaderRow: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 12,
    marginTop: 26,
  },
  sectionMeta: {
    color: colorTokens.text.muted,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.7,
    textTransform: "uppercase",
  },
  sectionTitle: {
    color: colorTokens.text.primary,
    fontSize: 18,
    fontWeight: "800",
  },
  subtitle: {
    color: colorTokens.text.muted,
    fontSize: 13,
    lineHeight: 18,
    marginTop: 8,
  },
  title: {
    color: colorTokens.text.primary,
    fontSize: 24,
    fontWeight: "800",
    lineHeight: 30,
    marginTop: 10,
  },
  typePill: {
    alignSelf: "flex-start",
    backgroundColor: colorTokens.surface.canvas,
    borderColor: colorTokens.border.default,
    borderRadius: 999,
    borderWidth: 1,
    color: colorTokens.text.muted,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.7,
    overflow: "hidden",
    paddingHorizontal: 10,
    paddingVertical: 5,
    textTransform: "uppercase",
  },
});

export function SourcesScreen({
  hideBack = false,
}: {
  hideBack?: boolean;
} = {}) {
  const router = useRouter();
  const [sources, setSources] = useState<LocalSourceLibrarySource[]>([]);
  const [downloads, setDownloads] = useState<SourceDownloadItem[]>([]);
  const [activeSourceId, setActiveSourceId] = useState<string | null>(null);
  const [selectedItemId, setSelectedItemId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [imageAuthToken, setImageAuthToken] = useState<string | null>(null);

  useEffect(() => {
    trackScreenView("sources");
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let token = await authService.getAccessToken();
      if (token && (await authService.isTokenExpired())) {
        try {
          await authService.refreshAccessToken();
          token = await authService.getAccessToken();
        } catch {
          token = null;
        }
      }
      if (!cancelled) setImageAuthToken(token);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const loadData = useCallback(async (mode: "initial" | "refresh" = "initial") => {
    if (mode === "initial") setLoading(true);
    if (mode === "refresh") setRefreshing(true);
    setMessage(null);
    try {
      const [library, downloadList] = await Promise.all([
        sourcesApi.getLocalSourceLibrary(),
        sourcesApi.listDownloads(),
      ]);
      const nextSources = Array.isArray(library.sources)
        ? library.sources.filter(isBuiltinLocalSource)
        : [];
      setSources(nextSources);
      setDownloads(Array.isArray(downloadList.items) ? downloadList.items : []);
      setActiveSourceId((current) =>
        current && nextSources.some((source) => source.source_id === current)
          ? current
          : nextSources[0]?.source_id ?? null,
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Failed to load sources.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const activeSource = useMemo(
    () => sources.find((source) => source.source_id === activeSourceId) ?? null,
    [activeSourceId, sources],
  );

  const downloadByItemId = useMemo(() => {
    const map = new Map<number, SourceDownloadItem>();
    for (const item of downloads) map.set(item.item_db_id, item);
    return map;
  }, [downloads]);

  const selectedItem = useMemo(
    () =>
      selectedItemId == null
        ? null
        : activeSource?.items.find((item) => item.item_db_id === selectedItemId) ?? null,
    [activeSource, selectedItemId],
  );

  useEffect(() => {
    if (selectedItemId != null && !selectedItem) {
      setSelectedItemId(null);
    }
  }, [selectedItem, selectedItemId]);

  const handleSelectSource = useCallback((sourceId: string) => {
    setActiveSourceId(sourceId);
    setSelectedItemId(null);
  }, []);

  const handleSelectItem = useCallback(
    (item: SourceShelfItem) => {
      if (activeSource?.source_type === "visual-reading") {
        const targetPath = `/comic/${encodeURIComponent(item.item_id)}`;
        trackEvent({
          event_name: "sources_open_item",
          module: "sources",
          action: "open_item",
          source_type: "visual_reading",
          content_id: item.item_id,
          attributes: { target_path: targetPath },
        });
        router.push(targetPath as never);
        return;
      }
      setSelectedItemId(item.item_db_id);
    },
    [activeSource?.source_type, router],
  );

  const openItem = useCallback(
    async (itemDbId: number, mode: string) => {
      setMessage(null);
      try {
        const data = await sourcesApi.openItem(itemDbId, mode);
        const targetPath = mapBackendRouteToMobile(data.path, data.query ?? {});
        trackEvent({
          event_name: "sources_open_item",
          module: "sources",
          action: "open_item",
          source_type: mode,
          content_id: String(itemDbId),
          attributes: { target_path: targetPath },
        });
        router.push(targetPath as never);
      } catch (error) {
        trackEvent({
          event_name: "sources_open_item_failed",
          module: "sources",
          action: "open_item",
          source_type: mode,
          content_id: String(itemDbId),
          success: false,
        });
        setMessage(
          error instanceof Error ? error.message : "Failed to open content.",
        );
      }
    },
    [router],
  );

  const pageContentContainerStyle = {
    paddingHorizontal: 16,
    paddingTop: hideBack ? 16 : 12,
    paddingBottom: 140,
  };

  const header = (
    <>
      {hideBack ? null : <SourcesBackButton onPress={() => router.back()} />}
      <SourcesPageTitle
        isRefreshPending={refreshing}
        onRefresh={() => void loadData("refresh")}
      />
      <SourcesMessageBanner message={message} />
      {sources.length > 0 ? (
          <SourceSelectorCard
            activeSource={activeSource}
            sources={sources}
            onSelectSource={handleSelectSource}
          />
      ) : null}
    </>
  );

  return (
    <SafeAreaView
      edges={hideBack ? ["top", "left", "right"] : undefined}
      className="flex-1 bg-surface-canvas"
      style={surfaceStyles.page}
    >
      <View style={styles.pageShell}>
        <View style={styles.backgroundGradientTop} />
        <View style={styles.backgroundGradientMiddle} />

        {loading ? (
          <LoadingSourcesCard />
        ) : sources.length === 0 ? (
          <View style={styles.foregroundLayer} className="px-4 pt-4">
            {hideBack ? null : <SourcesBackButton onPress={() => router.back()} />}
            <SourcesPageTitle
              isRefreshPending={refreshing}
              onRefresh={() => void loadData("refresh")}
            />
            <SourcesMessageBanner message={message} />
            <EmptySourcesPrompt />
          </View>
        ) : selectedItem ? (
          <View style={styles.foregroundLayer}>
            <SourceShelfDetail
              activeSourceType={activeSource?.source_type}
              download={downloadByItemId.get(selectedItem.item_db_id) ?? null}
              imageAuthToken={imageAuthToken}
              item={selectedItem}
              onBack={() => setSelectedItemId(null)}
              onOpenItem={(itemDbId, mode) => void openItem(itemDbId, mode)}
            />
          </View>
        ) : (
          <View style={styles.foregroundLayer}>
            <SourceShelfGrid
              activeSourceType={activeSource?.source_type}
              contentContainerStyle={pageContentContainerStyle}
              downloadByItemId={downloadByItemId}
              imageAuthToken={imageAuthToken}
              isLoading={refreshing}
              items={activeSource?.items ?? []}
              ListHeaderComponent={header}
              onSelectItem={handleSelectItem}
            />
          </View>
        )}
      </View>
    </SafeAreaView>
  );
}

export default function SourcesRoute() {
  return <SourcesScreen />;
}
