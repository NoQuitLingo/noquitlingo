import { useCallback, useEffect, useState } from "react";
import { ScrollView, Text, TouchableOpacity, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { apiGet, apiPost } from "@nce/api";

type DiscoverSource = {
  catalog_source_id: string;
  name: string;
  description?: string;
  source_type?: string;
  subscribed?: boolean;
};

type ReadingSource = {
  source_id: string;
  name: string;
  source_type?: string;
  status?: string;
  last_sync_at?: string | null;
};

const defaultName = "Economist EPUBs (GitHub)";

export default function SourcesScreen() {
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [discover, setDiscover] = useState<DiscoverSource[]>([]);
  const [sources, setSources] = useState<ReadingSource[]>([]);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [discoverResp, sourcesResp] = await Promise.all([
        apiGet("/api/discover/sources") as Promise<{
          items?: DiscoverSource[];
        }>,
        apiGet("/api/reading-sources") as Promise<{ items?: ReadingSource[] }>,
      ]);
      setDiscover(Array.isArray(discoverResp.items) ? discoverResp.items : []);
      setSources(Array.isArray(sourcesResp.items) ? sourcesResp.items : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load sources");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const subscribe = useCallback(
    async (item: DiscoverSource) => {
      setBusyId(item.catalog_source_id);
      setError(null);
      try {
        await apiPost("/api/reading-sources/subscribe", {
          catalog_source_id: item.catalog_source_id,
          display_name:
            item.catalog_source_id === "builtin-github-epub-directory"
              ? defaultName
              : item.name,
        });
        await reload();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Subscribe failed");
      } finally {
        setBusyId(null);
      }
    },
    [reload],
  );

  return (
    <SafeAreaView className="flex-1 bg-bg-base">
      <ScrollView
        className="flex-1 px-4 pt-4"
        contentContainerStyle={{ paddingBottom: 60 }}
      >
        <Text className="text-text-primary text-2xl font-bold">Discover</Text>
        <Text className="text-text-muted mt-1 text-xs">
          Subscribe to a source, then switch sources in Reading collection.
        </Text>

        {error ? (
          <View className="mt-4 rounded-xl border border-semantic-danger bg-semantic-danger-container p-3">
            <Text className="text-semantic-danger text-xs">{error}</Text>
          </View>
        ) : null}

        <View className="mt-4 rounded-2xl border border-border-default bg-bg-surface p-4">
          <Text className="text-text-primary font-semibold">
            Available Sources
          </Text>
          {loading ? (
            <Text className="text-text-muted mt-2 text-xs">Loading...</Text>
          ) : (
            discover.map((item) => {
              const subscribed = Boolean(item.subscribed);
              const busy = busyId === item.catalog_source_id;
              return (
                <View
                  key={item.catalog_source_id}
                  className="mt-2 rounded-xl border border-border-default bg-bg-base p-3"
                >
                  <Text className="text-text-primary text-sm font-medium">
                    {item.name}
                  </Text>
                  <Text className="text-text-muted mt-1 text-[11px]">
                    {item.description || item.catalog_source_id}
                  </Text>
                  <Text className="text-text-muted mt-1 text-[11px]">
                    {item.source_type || "source"}
                  </Text>
                  {subscribed ? (
                    <Text className="text-semantic-success mt-2 text-[11px]">
                      Subscribed
                    </Text>
                  ) : (
                    <TouchableOpacity
                      disabled={busy}
                      className="mt-3 rounded-full bg-accent-primary px-4 py-2 disabled:opacity-60"
                      onPress={() => void subscribe(item)}
                    >
                      <Text className="text-text-inverse text-center text-xs font-semibold">
                        {busy ? "Subscribing..." : "Subscribe"}
                      </Text>
                    </TouchableOpacity>
                  )}
                </View>
              );
            })
          )}
        </View>

        <View className="mt-4 rounded-2xl border border-border-default bg-bg-surface p-4">
          <Text className="text-text-primary font-semibold">
            Subscribed Sources
          </Text>
          {sources.length === 0 ? (
            <Text className="text-text-muted mt-2 text-xs">
              No subscribed source yet.
            </Text>
          ) : (
            sources.map((source) => (
              <View
                key={source.source_id}
                className="mt-2 rounded-xl border border-border-default bg-bg-base p-3"
              >
                <Text className="text-text-primary text-sm font-medium">
                  {source.name}
                </Text>
                <Text className="text-text-muted text-[11px]">
                  {source.source_type || "source"} · {source.status || "active"}
                </Text>
              </View>
            ))
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
