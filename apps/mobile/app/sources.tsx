import { useCallback, useEffect, useState } from "react";
import {
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { apiGet, apiPost } from "@nce/api";

type DiscoverItem = {
  plugin_key: string;
  name: string;
  installed_version?: string;
};

type SourceItem = {
  id: string;
  display_name: string;
  plugin_key: string;
  status: string;
};

const defaultTreeUrl =
  "https://github.com/hehonghui/awesome-english-ebooks/tree/master/01_economist";

export default function SourcesScreen() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [plugins, setPlugins] = useState<DiscoverItem[]>([]);
  const [sources, setSources] = useState<SourceItem[]>([]);
  const [name, setName] = useState("Economist EPUBs (GitHub)");
  const [treeUrl, setTreeUrl] = useState(defaultTreeUrl);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [discover, sourceList] = await Promise.all([
        apiGet("/api/plugins/discover") as Promise<{ plugins: DiscoverItem[] }>,
        apiGet("/api/sources") as Promise<{ items: SourceItem[] }>,
      ]);
      setPlugins(Array.isArray(discover.plugins) ? discover.plugins : []);
      setSources(Array.isArray(sourceList.items) ? sourceList.items : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load sources");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const installGithubPlugin = useCallback(async () => {
    try {
      await apiPost("/api/plugins/install", {
        plugin_key: "builtin-github-epub-directory",
      });
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Install failed");
    }
  }, [reload]);

  const createSource = useCallback(async () => {
    try {
      await apiPost("/api/sources", {
        plugin_key: "builtin-github-epub-directory",
        display_name: name,
        config: { tree_url: treeUrl },
      });
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Create source failed");
    }
  }, [name, reload, treeUrl]);

  const githubInstalled = plugins.some(
    (plugin) =>
      plugin.plugin_key === "builtin-github-epub-directory" &&
      !!plugin.installed_version,
  );

  return (
    <SafeAreaView className="flex-1 bg-bg-base">
      <ScrollView
        className="flex-1 px-4 pt-4"
        contentContainerStyle={{ paddingBottom: 60 }}
      >
        <Text className="text-text-primary text-2xl font-bold">
          Plugin Sources
        </Text>
        <Text className="text-text-muted mt-1 text-xs">
          Install connector plugins and create source instances.
        </Text>

        {error ? (
          <View className="mt-4 rounded-xl border border-semantic-danger bg-semantic-danger-container p-3">
            <Text className="text-semantic-danger text-xs">{error}</Text>
          </View>
        ) : null}

        <View className="mt-4 rounded-2xl border border-border-default bg-bg-surface p-4">
          <Text className="text-text-primary font-semibold">Discover</Text>
          {loading ? (
            <Text className="text-text-muted mt-2 text-xs">Loading...</Text>
          ) : (
            plugins.map((plugin) => (
              <View
                key={plugin.plugin_key}
                className="mt-2 rounded-xl border border-border-default bg-bg-base p-3"
              >
                <Text className="text-text-primary text-sm font-medium">
                  {plugin.name}
                </Text>
                <Text className="text-text-muted text-[11px]">
                  {plugin.plugin_key}
                </Text>
                {plugin.installed_version ? (
                  <Text className="text-semantic-success mt-1 text-[11px]">
                    Installed: {plugin.installed_version}
                  </Text>
                ) : null}
              </View>
            ))
          )}
          {!githubInstalled ? (
            <TouchableOpacity
              className="mt-3 rounded-full bg-accent-primary px-4 py-2"
              onPress={() => void installGithubPlugin()}
            >
              <Text className="text-text-inverse text-center text-xs font-semibold">
                Install GitHub EPUB Plugin
              </Text>
            </TouchableOpacity>
          ) : null}
        </View>

        <View className="mt-4 rounded-2xl border border-border-default bg-bg-surface p-4">
          <Text className="text-text-primary font-semibold">
            Create GitHub Source
          </Text>
          <TextInput
            value={name}
            onChangeText={setName}
            className="mt-3 rounded-xl border border-border-default bg-bg-base px-3 py-2 text-text-primary"
            placeholder="Display name"
            placeholderTextColor="#8a8a8a"
          />
          <TextInput
            value={treeUrl}
            onChangeText={setTreeUrl}
            className="mt-3 rounded-xl border border-border-default bg-bg-base px-3 py-2 text-text-primary"
            placeholder="GitHub tree URL"
            placeholderTextColor="#8a8a8a"
            multiline
          />
          <TouchableOpacity
            disabled={!githubInstalled}
            className="mt-3 rounded-full bg-accent-primary px-4 py-2 disabled:opacity-50"
            onPress={() => void createSource()}
          >
            <Text className="text-text-inverse text-center text-xs font-semibold">
              Create Source
            </Text>
          </TouchableOpacity>
        </View>

        <View className="mt-4 rounded-2xl border border-border-default bg-bg-surface p-4">
          <Text className="text-text-primary font-semibold">Your Sources</Text>
          {sources.length === 0 ? (
            <Text className="text-text-muted mt-2 text-xs">
              No source instances yet.
            </Text>
          ) : (
            sources.map((source) => (
              <View
                key={source.id}
                className="mt-2 rounded-xl border border-border-default bg-bg-base p-3"
              >
                <Text className="text-text-primary text-sm font-medium">
                  {source.display_name}
                </Text>
                <Text className="text-text-muted text-[11px]">
                  {source.plugin_key} · {source.status}
                </Text>
              </View>
            ))
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
