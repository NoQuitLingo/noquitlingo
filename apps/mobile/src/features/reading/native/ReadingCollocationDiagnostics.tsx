import { useI18n } from "@lumoralingo/i18n/react";
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type {
  ArticleReaderDiagnostics,
  CollocationBootstrapSnapshot,
  CollocationLoaderDiagnostics,
} from "@lumoralingo/shared";

import { rgbaToken } from "../../../styles/tokens";
import { useThemedStyles } from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";

type DiagnosticRow = { label: string; value: string };

export function buildReadingCollocationDiagnosticRows({
  bootstrapEnabled,
  snapshot,
  request,
  loader,
}: {
  bootstrapEnabled: boolean;
  snapshot?: CollocationBootstrapSnapshot;
  request?: ArticleReaderDiagnostics;
  loader: CollocationLoaderDiagnostics;
}): DiagnosticRow[] {
  return [
    { label: "mode", value: bootstrapEnabled ? "ON" : "OFF" },
    {
      label: "anchor",
      value: snapshot
        ? `${snapshot.anchor_source}:${snapshot.anchor_index}`
        : request?.collocationAnchorHint !== null &&
            request?.collocationAnchorHint !== undefined
          ? `hint:${request.collocationAnchorHint}`
          : "none",
    },
    {
      label: "range",
      value: snapshot
        ? `${snapshot.start_index}-${snapshot.end_index}`
        : "none",
    },
    {
      label: "coverage",
      value: snapshot
        ? `${snapshot.cache_hit_count}/${snapshot.requested_sentence_count}`
        : "0/0",
    },
    {
      label: "bundle",
      value: request ? `${request.bundleRequestDurationMs}ms` : "unknown",
    },
    {
      label: "seeded",
      value: String(loader.initialEntryCount),
    },
    {
      label: "requests",
      value: String(loader.foregroundRequestCount),
    },
    {
      label: "publishes",
      value: String(loader.publishWaveCount),
    },
  ];
}

export function ReadingCollocationDiagnostics({
  visible,
  sourceId,
  bootstrapEnabled,
  snapshot,
  request,
  loader,
}: {
  visible: boolean;
  sourceId: string;
  bootstrapEnabled: boolean;
  snapshot?: CollocationBootstrapSnapshot;
  request?: ArticleReaderDiagnostics;
  loader: CollocationLoaderDiagnostics;
}) {
  const { t, formatter } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const [expanded, setExpanded] = useState(false);
  if (!visible) return null;

  const rows = buildReadingCollocationDiagnosticRows({
    bootstrapEnabled,
    snapshot,
    request,
    loader,
  });

  if (!expanded) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("reading:diagnostics.open")}
        testID="reading-collocation-diagnostics-open"
        onPress={() => setExpanded(true)}
        style={themedStyles.badge}
      >
        <Text style={themedStyles.badgeText}>
          {t("reading:diagnostics.badge", {
            status: bootstrapEnabled ? "ON" : "OFF",
            hits: formatter.formatNumber(snapshot?.cache_hit_count || 0),
            requested: formatter.formatNumber(
              snapshot?.requested_sentence_count || 0,
            ),
          })}
        </Text>
      </Pressable>
    );
  }

  return (
    <View testID="reading-collocation-diagnostics" style={themedStyles.panel}>
      <View style={themedStyles.header}>
        <Text style={themedStyles.title}>{t("reading:diagnostics.title")}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("reading:diagnostics.close")}
          onPress={() => setExpanded(false)}
          hitSlop={8}
        >
          <Text style={themedStyles.close}>×</Text>
        </Pressable>
      </View>
      <Text numberOfLines={1} style={themedStyles.source}>
        {sourceId}
      </Text>
      {rows.map((row) => (
        <View key={row.label} style={themedStyles.row}>
          <Text style={themedStyles.label}>{row.label}</Text>
          <Text style={themedStyles.value}>{row.value}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  badge: {
    position: "absolute",
    right: 8,
    bottom: 64,
    zIndex: 100,
    borderRadius: 12,
    borderCurve: "continuous",
    paddingHorizontal: 9,
    paddingVertical: 6,
    backgroundColor: rgbaToken(colors.surface.inverseRgb, 0.9),
  },
  badgeText: {
    color: rgbaToken(colors.overlay.whiteRgb, 0.96),
    fontSize: 11,
    fontWeight: "700",
  },
  panel: {
    position: "absolute",
    right: 8,
    bottom: 64,
    zIndex: 100,
    width: 248,
    borderWidth: 1,
    borderColor: rgbaToken(colors.overlay.whiteRgb, 0.35),
    borderRadius: 12,
    borderCurve: "continuous",
    padding: 10,
    backgroundColor: rgbaToken(colors.surface.inverseRgb, 0.96),
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 4,
  },
  title: {
    color: rgbaToken(colors.overlay.whiteRgb, 0.98),
    fontSize: 12,
    fontWeight: "800",
  },
  close: {
    color: rgbaToken(colors.overlay.whiteRgb, 0.82),
    fontSize: 20,
    lineHeight: 20,
  },
  source: {
    marginBottom: 6,
    color: rgbaToken(colors.overlay.whiteRgb, 0.82),
    fontSize: 9,
  },
  row: {
    minHeight: 18,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  label: {
    color: rgbaToken(colors.overlay.whiteRgb, 0.68),
    fontSize: 10,
  },
  value: {
    color: rgbaToken(colors.overlay.whiteRgb, 0.96),
    fontSize: 10,
    fontWeight: "700",
  },
}));
