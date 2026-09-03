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
import { useI18n } from "@lumoralingo/i18n/react";
import {
  clearAnalyticsTrackerDebugState,
  flushAnalyticsTrackerNow,
  getAnalyticsTrackerDebugSnapshot,
  subscribeAnalyticsTrackerDebug,
  trackSampleAnalyticsEvent,
} from "../../src/utils/analyticsTracker";

import { useMobileTheme } from "../../src/theme/mobileThemeContext";
const PAGE_SIZE = 40;

export default function AnalyticsDebugScreen() {
  const { formatter, t } = useI18n();
  const { surfaces, nativeWindFallbacks, colors } = useMobileTheme();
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
    <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaces.page}>
      <View
        className="h-14 flex-row items-center px-4 border-b border-border-default bg-surface-card"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <TouchableOpacity
          accessibilityLabel={t("diagnostics:analytics.back")}
          onPress={() => router.back()}
          className="p-2 -ml-2"
        >
          <ChevronLeft color={colors.text.secondary} size={24} />
        </TouchableOpacity>
        <Text className="text-text-primary font-bold ml-2">
          {t("diagnostics:analytics.mobileTitle")}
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
            <Send size={14} color={colors.text.primary} />
            <Text className="text-action-primary-bg text-[11px] font-bold uppercase ml-1">
              {t("diagnostics:analytics.actions.sample")}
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
            <RefreshCw size={14} color={colors.action.secondaryBg} />
            <Text className="text-text-secondary text-[11px] font-bold uppercase ml-1">
              {t("diagnostics:analytics.actions.flush")}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            onPress={() => {
              clearAnalyticsTrackerDebugState();
            }}
            className="px-3 py-2 rounded-lg border border-border-default bg-surface-card flex-row items-center"
            style={nativeWindFallbacks.borderDefault}
          >
            <Trash2 size={14} color={colors.action.secondaryBg} />
            <Text className="text-text-secondary text-[11px] font-bold uppercase ml-1">
              {t("diagnostics:analytics.actions.clear")}
            </Text>
          </TouchableOpacity>
        </View>

        <View
          className="bg-surface-card border border-border-default rounded-xl p-4 mb-4"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-text-primary font-semibold mb-3">
            {t("diagnostics:analytics.state.title")}
          </Text>
          <Text className="text-text-secondary text-xs">
            {t("diagnostics:analytics.state.initialized")}:{" "}
            {t(
              snapshot.initialized
                ? "diagnostics:common.yes"
                : "diagnostics:common.no",
            )}
          </Text>
          <Text className="text-text-secondary text-xs mt-1">
            {t("diagnostics:analytics.state.queueLength")}:{" "}
            {formatter.formatNumber(snapshot.queueLength)}
          </Text>
          <Text className="text-text-secondary text-xs mt-1">
            {t("diagnostics:analytics.state.flushing")}:{" "}
            {t(
              snapshot.isFlushing
                ? "diagnostics:common.yes"
                : "diagnostics:common.no",
            )}
          </Text>
        </View>

        <View
          className="bg-surface-card border border-border-default rounded-xl p-4 mb-4"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-text-primary font-semibold mb-3">
            {t("diagnostics:analytics.history.recentQueue")}
          </Text>
          {snapshot.recentEvents.length === 0 ? (
            <Text className="text-text-muted text-xs">
              {t("diagnostics:analytics.history.emptyQueue")}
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
            {t("diagnostics:analytics.history.flush")}
          </Text>
          {snapshot.flushHistory.length === 0 ? (
            <Text className="text-text-muted text-xs">
              {t("diagnostics:analytics.history.emptyFlush")}
            </Text>
          ) : (
            snapshot.flushHistory.slice(0, 10).map((entry, index) => (
              <View
                key={`${entry.startedAt}-${index}`}
                className="mb-2 p-2 rounded-lg bg-surface-raised border border-border-default"
                style={nativeWindFallbacks.borderDefault}
              >
                <Text className="text-text-primary text-xs font-semibold">
                  {t(
                    entry.success
                      ? "diagnostics:common.success"
                      : "diagnostics:common.failed",
                  )}{" "}
                  ({formatter.formatNumber(entry.eventCount)})
                </Text>
                <Text className="text-text-muted text-[10px] mt-1">
                  {formatter.formatInstant(entry.startedAt, {
                    dateStyle: "medium",
                    timeStyle: "medium",
                  })}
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
            {t("diagnostics:analytics.history.server")}
          </Text>

          <View className="flex-row gap-2 mb-2">
            <TextInput
              className="flex-1 h-10 px-3 rounded-lg border border-border-default bg-surface-canvas text-text-primary"
              style={nativeWindFallbacks.borderDefault}
              value={moduleFilter}
              onChangeText={setModuleFilter}
              placeholder={t("diagnostics:analytics.history.module")}
              placeholderTextColor={colors.text.muted}
            />
            <TextInput
              className="flex-1 h-10 px-3 rounded-lg border border-border-default bg-surface-canvas text-text-primary"
              style={nativeWindFallbacks.borderDefault}
              value={eventNameFilter}
              onChangeText={setEventNameFilter}
              placeholder={t("diagnostics:analytics.history.eventName")}
              placeholderTextColor={colors.text.muted}
            />
          </View>

          <View className="flex-row items-center justify-between mb-3">
            <Text className="text-text-muted text-xs">
              {t("diagnostics:analytics.history.total", {
                count: formatter.formatNumber(total),
              })}
            </Text>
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
                  {t("diagnostics:common.apply")}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                disabled={page === 0}
                onPress={() => setPage((prev) => Math.max(0, prev - 1))}
                className="px-2 py-1 rounded border border-border-default bg-surface-raised"
                style={[
                  nativeWindFallbacks.borderDefault,
                  { opacity: page === 0 ? 0.4 : 1 },
                ]}
              >
                <Text className="text-text-secondary text-[10px] uppercase font-bold">
                  {t("diagnostics:common.previous")}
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
                  {t("diagnostics:common.next")}
                </Text>
              </TouchableOpacity>
            </View>
          </View>

          {eventsLoading ? (
            <View className="py-8 items-center">
              <ActivityIndicator size="small" color={colors.text.primary} />
            </View>
          ) : serverEvents.length === 0 ? (
            <Text className="text-text-muted text-xs">
              {t("diagnostics:analytics.history.emptyServer")}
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
                  {event.module}/{event.action} -{" "}
                  {formatter.formatInstant(event.occurred_at, {
                    dateStyle: "medium",
                    timeStyle: "medium",
                  })}
                </Text>
              </View>
            ))
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
