import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type {
  ArticleReaderDiagnostics,
  CollocationBootstrapSnapshot,
  CollocationLoaderDiagnostics,
} from "@lumoralingo/shared";

import { colorTokens, rgbaToken } from "../../../styles/tokens";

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
  onToggleNextOpen,
}: {
  visible: boolean;
  sourceId: string;
  bootstrapEnabled: boolean;
  snapshot?: CollocationBootstrapSnapshot;
  request?: ArticleReaderDiagnostics;
  loader: CollocationLoaderDiagnostics;
  onToggleNextOpen: () => void;
}) {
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
        accessibilityLabel="Open reading collocation diagnostics"
        testID="reading-collocation-diagnostics-open"
        onPress={() => setExpanded(true)}
        style={styles.badge}
      >
        <Text style={styles.badgeText}>
          🔍 Colloc {bootstrapEnabled ? "ON" : "OFF"}{" "}
          {snapshot?.cache_hit_count || 0}/
          {snapshot?.requested_sentence_count || 0}
        </Text>
      </Pressable>
    );
  }

  return (
    <View testID="reading-collocation-diagnostics" style={styles.panel}>
      <View style={styles.header}>
        <Text style={styles.title}>🔍 Collocation Bootstrap</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close reading collocation diagnostics"
          onPress={() => setExpanded(false)}
          hitSlop={8}
        >
          <Text style={styles.close}>×</Text>
        </Pressable>
      </View>
      <Text numberOfLines={1} style={styles.source}>
        {sourceId}
      </Text>
      {rows.map((row) => (
        <View key={row.label} style={styles.row}>
          <Text style={styles.label}>{row.label}</Text>
          <Text style={styles.value}>{row.value}</Text>
        </View>
      ))}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Use collocation bootstrap ${bootstrapEnabled ? "off" : "on"} next open`}
        testID="reading-collocation-diagnostics-toggle"
        onPress={onToggleNextOpen}
        style={styles.toggle}
      >
        <Text style={styles.toggleText}>
          下次启动改为 {bootstrapEnabled ? "OFF" : "ON"}
        </Text>
      </Pressable>
      <Text style={styles.hint}>切换后完全关闭 App，再重新打开文章</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    position: "absolute",
    right: 8,
    bottom: 64,
    zIndex: 100,
    borderRadius: 12,
    borderCurve: "continuous",
    paddingHorizontal: 9,
    paddingVertical: 6,
    backgroundColor: rgbaToken(colorTokens.surface.inverseRgb, 0.9),
  },
  badgeText: {
    color: rgbaToken(colorTokens.overlay.whiteRgb, 0.96),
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
    borderColor: rgbaToken(colorTokens.overlay.whiteRgb, 0.35),
    borderRadius: 12,
    borderCurve: "continuous",
    padding: 10,
    backgroundColor: rgbaToken(colorTokens.surface.inverseRgb, 0.96),
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 4,
  },
  title: {
    color: rgbaToken(colorTokens.overlay.whiteRgb, 0.98),
    fontSize: 12,
    fontWeight: "800",
  },
  close: {
    color: rgbaToken(colorTokens.overlay.whiteRgb, 0.82),
    fontSize: 20,
    lineHeight: 20,
  },
  source: {
    marginBottom: 6,
    color: rgbaToken(colorTokens.overlay.whiteRgb, 0.82),
    fontSize: 9,
  },
  row: {
    minHeight: 18,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  label: {
    color: rgbaToken(colorTokens.overlay.whiteRgb, 0.68),
    fontSize: 10,
  },
  value: {
    color: rgbaToken(colorTokens.overlay.whiteRgb, 0.96),
    fontSize: 10,
    fontWeight: "700",
  },
  toggle: {
    alignItems: "center",
    marginTop: 7,
    borderRadius: 8,
    borderCurve: "continuous",
    paddingHorizontal: 8,
    paddingVertical: 7,
    backgroundColor: rgbaToken(colorTokens.status.infoRgb, 0.9),
  },
  toggleText: {
    color: rgbaToken(colorTokens.overlay.whiteRgb, 0.98),
    fontSize: 11,
    fontWeight: "700",
  },
  hint: {
    marginTop: 5,
    color: rgbaToken(colorTokens.overlay.whiteRgb, 0.75),
    fontSize: 9,
    textAlign: "center",
  },
});
