import { useCallback, useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import {
  authService,
  type LocalSourceLibrarySource,
  type SourceDownloadItem,
  sourcesApi,
} from "@lumoralingo/api";

import { mapBackendRouteToMobile } from "../../../utils/mobileRouteMapper";
import { trackEvent, trackScreenView } from "../../../utils/analyticsTracker";
import { surfaceStyles } from "../../../styles/surfaces";
import { SourceSelectorCard } from "./SourceSelectorCard";
import { SourceShelfGrid } from "./SourceShelfGrid";
import { styles } from "./SourcesScreen.styles";
import { isBuiltinLocalSource } from "./SourcesScreen.helpers";
import {
  EmptySourcesPrompt,
  LoadingSourcesCard,
  SourcesBackButton,
  SourcesMessageBanner,
  SourcesPageTitle,
} from "./SourcesScreenParts";

export function SourcesScreen({
  hideBack = false,
}: {
  hideBack?: boolean;
} = {}) {
  const router = useRouter();
  const [sources, setSources] = useState<LocalSourceLibrarySource[]>([]);
  const [downloads, setDownloads] = useState<SourceDownloadItem[]>([]);
  const [activeSourceId, setActiveSourceId] = useState<string | null>(null);
  const [isSourceMenuOpen, setIsSourceMenuOpen] = useState(false);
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
      <SourcesPageTitle />
      <SourcesMessageBanner message={message} />
      {sources.length > 0 ? (
        <SourceSelectorCard
          activeSource={activeSource}
          isMenuOpen={isSourceMenuOpen}
          isRefreshPending={refreshing}
          sources={sources}
          onRefresh={() => void loadData("refresh")}
          onSelectSource={(sourceId) => {
            setActiveSourceId(sourceId);
            setIsSourceMenuOpen(false);
          }}
          onToggleMenu={() => setIsSourceMenuOpen((prev) => !prev)}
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
            <SourcesPageTitle />
            <SourcesMessageBanner message={message} />
            <EmptySourcesPrompt />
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
              onOpenItem={(itemDbId, mode) => void openItem(itemDbId, mode)}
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
