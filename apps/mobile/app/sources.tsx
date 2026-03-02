import { useCallback, useEffect, useState } from "react";
import {
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { apiDelete, apiGet, apiPost } from "@nce/api";

type DiscoverSource = {
  source_definition_id: string;
  name: string;
  description?: string;
  source_type?: string;
  connector_type?: string;
  resource_domain?: string;
  subscribed?: boolean;
};

type SourceRegistry = {
  registry_id: string;
  name: string;
  url: string;
  enabled: boolean;
  builtin: boolean;
};

type ReadingSource = {
  source_id: string;
  name: string;
  source_definition_id?: string;
  status?: string;
  last_sync_at?: string | null;
};

const defaultName = "Economist EPUBs (GitHub)";

export default function SourcesScreen() {
  const [loading, setLoading] = useState(true);
  const [registryBusy, setRegistryBusy] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [discover, setDiscover] = useState<DiscoverSource[]>([]);
  const [sources, setSources] = useState<ReadingSource[]>([]);
  const [registries, setRegistries] = useState<SourceRegistry[]>([]);
  const [discoverQuery, setDiscoverQuery] = useState("");
  const [newRegistryName, setNewRegistryName] = useState("");
  const [newRegistryUrl, setNewRegistryUrl] = useState("");

  const reload = useCallback(async (queryText: string) => {
    setLoading(true);
    setError(null);
    try {
      const query = queryText.trim();
      const discoverPath = query
        ? `/api/discover/sources?q=${encodeURIComponent(query)}`
        : "/api/discover/sources";
      const [discoverResp, sourcesResp] = await Promise.all([
        apiGet(discoverPath) as Promise<{
          items?: DiscoverSource[];
          registries?: SourceRegistry[];
        }>,
        apiGet("/api/reading-sources") as Promise<{ items?: ReadingSource[] }>,
      ]);
      setDiscover(Array.isArray(discoverResp.items) ? discoverResp.items : []);
      setSources(Array.isArray(sourcesResp.items) ? sourcesResp.items : []);
      setRegistries(
        Array.isArray(discoverResp.registries) ? discoverResp.registries : [],
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load sources");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload("");
  }, [reload]);

  const subscribe = useCallback(
    async (item: DiscoverSource) => {
      setBusyId(item.source_definition_id);
      setError(null);
      try {
        await apiPost("/api/reading-sources/subscribe", {
          source_definition_id: item.source_definition_id,
          display_name:
            item.source_definition_id === "builtin-github-epub-directory"
              ? defaultName
              : item.name,
        });
        await reload(discoverQuery);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Subscribe failed");
      } finally {
        setBusyId(null);
      }
    },
    [discoverQuery, reload],
  );

  const addRegistry = useCallback(async () => {
    const url = newRegistryUrl.trim();
    if (!url) {
      setError("Registry URL is required");
      return;
    }
    setRegistryBusy(true);
    setError(null);
    try {
      await apiPost("/api/source-registries", {
        name: newRegistryName.trim() || undefined,
        url,
      });
      setNewRegistryName("");
      setNewRegistryUrl("");
      await reload(discoverQuery);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to add registry");
    } finally {
      setRegistryBusy(false);
    }
  }, [discoverQuery, newRegistryName, newRegistryUrl, reload]);

  const removeRegistry = useCallback(
    async (registryId: string) => {
      setRegistryBusy(true);
      setError(null);
      try {
        await apiDelete(
          `/api/source-registries/${encodeURIComponent(registryId)}`,
        );
        await reload(discoverQuery);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to delete registry");
      } finally {
        setRegistryBusy(false);
      }
    },
    [discoverQuery, reload],
  );

  return (
    <SafeAreaView className="flex-1 bg-bg-base">
      <ScrollView
        className="flex-1 px-4 pt-4"
        contentContainerStyle={{ paddingBottom: 60 }}
      >
        <Text className="text-text-primary text-2xl font-bold">Discover</Text>
        <Text className="text-text-muted mt-1 text-xs">
          Add registry endpoints, then subscribe usable sources.
        </Text>

        {error ? (
          <View className="mt-4 rounded-xl border border-semantic-danger bg-semantic-danger-container p-3">
            <Text className="text-semantic-danger text-xs">{error}</Text>
          </View>
        ) : null}

        <View className="mt-4 rounded-2xl border border-border-default bg-bg-surface p-4">
          <Text className="text-text-primary font-semibold">Registry</Text>
          <TextInput
            value={newRegistryName}
            onChangeText={setNewRegistryName}
            className="text-text-primary mt-3 rounded-xl border border-border-default bg-bg-base px-3 py-2 text-xs"
            placeholder="Registry name (optional)"
            placeholderTextColor="#9CA3AF"
          />
          <TextInput
            value={newRegistryUrl}
            onChangeText={setNewRegistryUrl}
            className="text-text-primary mt-2 rounded-xl border border-border-default bg-bg-base px-3 py-2 text-xs"
            placeholder="https://example.com/source-registry.json"
            placeholderTextColor="#9CA3AF"
            autoCapitalize="none"
          />
          <TouchableOpacity
            disabled={registryBusy}
            className="mt-3 rounded-full bg-accent-primary px-4 py-2 disabled:opacity-60"
            onPress={() => void addRegistry()}
          >
            <Text className="text-text-inverse text-center text-xs font-semibold">
              Add Registry
            </Text>
          </TouchableOpacity>

          {registries.map((registry) => (
            <View
              key={registry.registry_id}
              className="mt-2 rounded-xl border border-border-default bg-bg-base p-3"
            >
              <Text className="text-text-primary text-xs font-semibold">
                {registry.name}
              </Text>
              <Text className="text-text-muted mt-1 text-[11px]">
                {registry.url}
              </Text>
              {registry.builtin ? (
                <Text className="text-text-muted mt-2 text-[11px]">
                  Built-in
                </Text>
              ) : (
                <TouchableOpacity
                  disabled={registryBusy}
                  className="mt-2 rounded-full border border-border-default bg-bg-surface px-3 py-1.5 disabled:opacity-60"
                  onPress={() => void removeRegistry(registry.registry_id)}
                >
                  <Text className="text-text-secondary text-center text-[11px] font-semibold">
                    Remove
                  </Text>
                </TouchableOpacity>
              )}
            </View>
          ))}
        </View>

        <View className="mt-4 rounded-2xl border border-border-default bg-bg-surface p-4">
          <Text className="text-text-primary font-semibold">
            Search Sources
          </Text>
          <TextInput
            value={discoverQuery}
            onChangeText={setDiscoverQuery}
            className="text-text-primary mt-3 rounded-xl border border-border-default bg-bg-base px-3 py-2 text-xs"
            placeholder="Search name/type/domain"
            placeholderTextColor="#9CA3AF"
          />
          <TouchableOpacity
            disabled={loading}
            className="mt-3 rounded-full bg-accent-primary px-4 py-2 disabled:opacity-60"
            onPress={() => void reload(discoverQuery)}
          >
            <Text className="text-text-inverse text-center text-xs font-semibold">
              Search
            </Text>
          </TouchableOpacity>
        </View>

        <View className="mt-4 rounded-2xl border border-border-default bg-bg-surface p-4">
          <Text className="text-text-primary font-semibold">
            Available Sources
          </Text>
          {loading ? (
            <Text className="text-text-muted mt-2 text-xs">Loading...</Text>
          ) : (
            discover.map((item) => {
              const subscribed = Boolean(item.subscribed);
              const busy = busyId === item.source_definition_id;
              return (
                <View
                  key={item.source_definition_id}
                  className="mt-2 rounded-xl border border-border-default bg-bg-base p-3"
                >
                  <Text className="text-text-primary text-sm font-medium">
                    {item.name}
                  </Text>
                  <Text className="text-text-muted mt-1 text-[11px]">
                    {item.description || item.source_definition_id}
                  </Text>
                  <Text className="text-text-muted mt-1 text-[11px]">
                    {item.resource_domain || "reading"} ·{" "}
                    {item.connector_type || item.source_type || "source"}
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
                  {source.source_definition_id || "source"} ·{" "}
                  {source.status || "active"}
                </Text>
              </View>
            ))
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
