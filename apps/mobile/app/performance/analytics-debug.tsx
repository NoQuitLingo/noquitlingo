import { useEffect, useState, useSyncExternalStore } from "react";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  ActivityIndicator,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import { ChevronLeft, RefreshCw, Send, Trash2 } from "lucide-react-native";
import { analyticsApi, type AnalyticsEventRecord } from "@lumoralingo/api";
import {
  clearAnalyticsTrackerDebugState,
  flushAnalyticsTrackerNow,
  getAnalyticsTrackerDebugSnapshot,
  subscribeAnalyticsTrackerDebug,
  trackSampleAnalyticsEvent,
} from "../../src/utils/analyticsTracker";
import { nativeWindFallbacks } from "../../src/styles/nativeWindFallbacks";
import { surfaceStyles } from "../../src/styles/surfaces";
import { colorTokens } from "../../src/styles/tokens";

const PAGE_SIZE = 40;

export default function AnalyticsDebugScreen() {
  const router = useRouter();
  const [serverEvents, setServerEvents] = useState<AnalyticsEventRecord[]>([]);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [moduleFilter, setModuleFilter] = useState("");
  const [eventNameFilter, setEventNameFilter] = useState("");
  const [page, setPage] = useState(0);
  const [total, setTotal] = useState(0);

  const snapshot = useSyncExternalStore(
    subscribeAnalyticsTrackerDebug,
    getAnalyticsTrackerDebugSnapshot,
    getAnalyticsTrackerDebugSnapshot,
  );

  const loadServerEvents = async (pageIndex: number = page) => {
    setEventsLoading(true);
    try {
      const response = await analyticsApi.getEvents({
        limit: PAGE_SIZE,
        offset: pageIndex * PAGE_SIZE,
        module: moduleFilter.trim() || undefined,
        event_name: eventNameFilter.trim() || undefined,
      });
      setServerEvents(response.items || []);
      setTotal(response.total || 0);
    } catch {
      setServerEvents([]);
      setTotal(0);
    } finally {
      setEventsLoading(false);
    }
  };

  useEffect(() => {
    void loadServerEvents(page);
  }, [page]);

  return (
    <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaceStyles.page}>
      <View
        className="h-14 flex-row items-center px-4 border-b border-border-default bg-surface-card"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <TouchableOpacity onPress={() => router.back()} className="p-2 -ml-2">
          <ChevronLeft color={colorTokens.text.secondary} size={24} />
        </TouchableOpacity>
        <Text className="text-text-primary font-bold ml-2">
          Analytics Debug
        </Text>
      </View>

      <ScrollView
        className="flex-1 px-4 pt-4"
        contentContainerStyle={{ paddingBottom: 120 }}
      >
        <View className="flex-row gap-2 mb-4">
          <TouchableOpacity
            onPress={() => trackSampleAnalyticsEvent()}
            className="px-3 py-2 rounded-lg border border-action-primary-bg/30 bg-action-primary-bg/10 flex-row items-center"
            style={nativeWindFallbacks.primarySoft}
          >
            <Send size={14} color={colorTokens.text.primary} />
            <Text className="text-action-primary-bg text-[11px] font-bold uppercase ml-1">
              Sample
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            onPress={() => {
              void flushAnalyticsTrackerNow();
              void loadServerEvents();
            }}
            className="px-3 py-2 rounded-lg border border-border-default bg-surface-card flex-row items-center"
            style={nativeWindFallbacks.borderDefault}
          >
            <RefreshCw size={14} color={colorTokens.action.secondaryBg} />
            <Text className="text-text-secondary text-[11px] font-bold uppercase ml-1">
              Flush
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            onPress={() => {
              clearAnalyticsTrackerDebugState();
            }}
            className="px-3 py-2 rounded-lg border border-border-default bg-surface-card flex-row items-center"
            style={nativeWindFallbacks.borderDefault}
          >
            <Trash2 size={14} color={colorTokens.action.secondaryBg} />
            <Text className="text-text-secondary text-[11px] font-bold uppercase ml-1">
              Clear
            </Text>
          </TouchableOpacity>
        </View>

        <View
          className="bg-surface-card border border-border-default rounded-xl p-4 mb-4"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-text-primary font-semibold mb-3">
            Tracker State
          </Text>
          <Text className="text-text-secondary text-xs">
            Initialized: {snapshot.initialized ? "Yes" : "No"}
          </Text>
          <Text className="text-text-secondary text-xs mt-1">
            Queue Length: {snapshot.queueLength}
          </Text>
          <Text className="text-text-secondary text-xs mt-1">
            Flushing: {snapshot.isFlushing ? "Yes" : "No"}
          </Text>
        </View>

        <View
          className="bg-surface-card border border-border-default rounded-xl p-4 mb-4"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-text-primary font-semibold mb-3">
            Recent Queue Events
          </Text>
          {snapshot.recentEvents.length === 0 ? (
            <Text className="text-text-muted text-xs">
              No local queued events.
            </Text>
          ) : (
            snapshot.recentEvents.slice(0, 10).map((event) => (
              <View
                key={event.client_event_id}
                className="mb-2 p-2 rounded-lg bg-surface-raised border border-border-default"
                style={nativeWindFallbacks.borderDefault}
              >
                <Text className="text-text-primary text-xs font-semibold">
                  {event.event_name}
                </Text>
                <Text className="text-text-muted text-[10px] mt-1">
                  {event.module}/{event.action}
                </Text>
              </View>
            ))
          )}
        </View>

        <View
          className="bg-surface-card border border-border-default rounded-xl p-4 mb-4"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-text-primary font-semibold mb-3">
            Flush History
          </Text>
          {snapshot.flushHistory.length === 0 ? (
            <Text className="text-text-muted text-xs">
              No flush attempts yet.
            </Text>
          ) : (
            snapshot.flushHistory.slice(0, 10).map((entry, index) => (
              <View
                key={`${entry.startedAt}-${index}`}
                className="mb-2 p-2 rounded-lg bg-surface-raised border border-border-default"
                style={nativeWindFallbacks.borderDefault}
              >
                <Text className="text-text-primary text-xs font-semibold">
                  {entry.success ? "Success" : "Failed"} ({entry.eventCount})
                </Text>
                <Text className="text-text-muted text-[10px] mt-1">
                  {entry.startedAt}
                </Text>
              </View>
            ))
          )}
        </View>

        <View
          className="bg-surface-card border border-border-default rounded-xl p-4"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-text-primary font-semibold mb-3">
            Server Events
          </Text>

          <View className="flex-row gap-2 mb-2">
            <TextInput
              className="flex-1 h-10 px-3 rounded-lg border border-border-default bg-surface-canvas text-text-primary"
              style={nativeWindFallbacks.borderDefault}
              value={moduleFilter}
              onChangeText={setModuleFilter}
              placeholder="Module"
              placeholderTextColor={colorTokens.text.muted}
            />
            <TextInput
              className="flex-1 h-10 px-3 rounded-lg border border-border-default bg-surface-canvas text-text-primary"
              style={nativeWindFallbacks.borderDefault}
              value={eventNameFilter}
              onChangeText={setEventNameFilter}
              placeholder="Event name"
              placeholderTextColor={colorTokens.text.muted}
            />
          </View>

          <View className="flex-row items-center justify-between mb-3">
            <Text className="text-text-muted text-xs">Total: {total}</Text>
            <View className="flex-row gap-2">
              <TouchableOpacity
                onPress={() => {
                  setPage(0);
                  void loadServerEvents(0);
                }}
                className="px-2 py-1 rounded border border-border-default bg-surface-raised"
                style={nativeWindFallbacks.borderDefault}
              >
                <Text className="text-text-secondary text-[10px] uppercase font-bold">
                  Apply
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                disabled={page === 0}
                onPress={() => setPage((prev) => Math.max(0, prev - 1))}
                className="px-2 py-1 rounded border border-border-default bg-surface-raised"
                style={[nativeWindFallbacks.borderDefault, { opacity: page === 0 ? 0.4 : 1 }]}
              >
                <Text className="text-text-secondary text-[10px] uppercase font-bold">
                  Prev
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                disabled={(page + 1) * PAGE_SIZE >= total}
                onPress={() => setPage((prev) => prev + 1)}
                className="px-2 py-1 rounded border border-border-default bg-surface-raised"
                style={[
                  nativeWindFallbacks.borderDefault,
                  { opacity: (page + 1) * PAGE_SIZE >= total ? 0.4 : 1 },
                ]}
              >
                <Text className="text-text-secondary text-[10px] uppercase font-bold">
                  Next
                </Text>
              </TouchableOpacity>
            </View>
          </View>

          {eventsLoading ? (
            <View className="py-8 items-center">
              <ActivityIndicator size="small" color={colorTokens.text.primary} />
            </View>
          ) : serverEvents.length === 0 ? (
            <Text className="text-text-muted text-xs">
              No server events found.
            </Text>
          ) : (
            serverEvents.map((event) => (
              <View
                key={event.id}
                className="mb-2 p-2 rounded-lg bg-surface-raised border border-border-default"
                style={nativeWindFallbacks.borderDefault}
              >
                <Text className="text-text-primary text-xs font-semibold">
                  {event.event_name}
                </Text>
                <Text className="text-text-muted text-[10px] mt-1">
                  {event.module}/{event.action} - {event.occurred_at}
                </Text>
              </View>
            ))
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
