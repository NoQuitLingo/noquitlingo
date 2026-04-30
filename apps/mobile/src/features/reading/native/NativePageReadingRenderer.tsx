import React, { useCallback, useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";
import { FlashList } from "@shopify/flash-list";

import { buildReadingAssetUrl } from "../readingAssetUrl";
import { NativeImageBlock } from "./NativeImageBlock";
import type {
  NativeArticleHeaderNode,
  NativeImageNode,
  NativeReadingNode,
} from "./types";

type EmptyPageNode = {
  kind: "empty";
  nodeId: "empty-pages";
};

type NativePageReadingItem =
  | NativeArticleHeaderNode
  | NativeImageNode
  | EmptyPageNode;

interface NativePageReadingRendererProps {
  nodes: NativeReadingNode[];
  sourceId?: string;
  baseUrl?: string;
  accessToken?: string;
  onImagePress?: (imageUrl: string, alt?: string, caption?: string) => void;
}

const EMPTY_PAGE_NODE: EmptyPageNode = { kind: "empty", nodeId: "empty-pages" };

export function NativePageReadingRenderer({
  nodes,
  sourceId,
  baseUrl = "",
  accessToken,
  onImagePress,
}: NativePageReadingRendererProps) {
  const data = useMemo<NativePageReadingItem[]>(() => {
    const header = nodes.find(
      (node): node is NativeArticleHeaderNode => node.kind === "article-header",
    );
    const images = nodes.filter(
      (node): node is NativeImageNode =>
        node.kind === "image" && Boolean(node.imagePath),
    );
    return [header, ...(images.length > 0 ? images : [EMPTY_PAGE_NODE])].filter(
      Boolean,
    ) as NativePageReadingItem[];
  }, [nodes]);

  const renderItem = useCallback(
    ({ item, index }: { item: NativePageReadingItem; index: number }) => {
      if (item.kind === "article-header") {
        return (
          <View style={styles.header}>
            <View style={styles.headerMetaRow}>
              <Text style={styles.modeBadge}>Image pages</Text>
              <View style={styles.headerRule} />
            </View>
            <Text style={styles.title}>{item.title}</Text>
            {item.metaLine ? (
              <Text style={styles.metaLine}>{item.metaLine}</Text>
            ) : null}
          </View>
        );
      }

      if (item.kind === "empty") {
        return (
          <View style={styles.emptyState}>
            <Text style={styles.emptyText}>No image pages available.</Text>
          </View>
        );
      }

      const imageUrl = buildReadingAssetUrl({
        baseUrl,
        sourceId,
        assetPath: item.imagePath,
        accessToken,
      });

      return (
        <View testID={`page-${item.pageIndex ?? index}`}>
          <NativeImageBlock
            node={item}
            imageUrl={imageUrl}
            fallbackAspectRatio={2 / 3}
            onPressImage={onImagePress}
          />
        </View>
      );
    },
    [accessToken, baseUrl, onImagePress, sourceId],
  );

  return (
    <FlashList
      data={data}
      keyExtractor={(item) => item.nodeId}
      renderItem={renderItem}
      contentContainerStyle={styles.contentContainer}
    />
  );
}

const styles = StyleSheet.create({
  contentContainer: {
    paddingBottom: 72,
  },
  emptyState: {
    alignItems: "center",
    borderColor: "#dde1e7",
    borderRadius: 18,
    borderStyle: "dashed",
    borderWidth: 1,
    marginHorizontal: 20,
    marginTop: 18,
    paddingHorizontal: 18,
    paddingVertical: 48,
  },
  emptyText: {
    color: "#6b7280",
    fontSize: 14,
    lineHeight: 20,
  },
  header: {
    paddingBottom: 30,
    paddingHorizontal: 24,
    paddingTop: 40,
  },
  headerMetaRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
    marginBottom: 20,
  },
  headerRule: {
    backgroundColor: "rgba(181, 118, 20, 0.25)",
    flex: 1,
    height: 1,
  },
  metaLine: {
    borderTopColor: "rgba(28, 28, 30, 0.12)",
    borderTopWidth: 1,
    color: "#6b7280",
    fontFamily: "monospace",
    fontSize: 11,
    letterSpacing: 0.8,
    lineHeight: 18,
    marginTop: 18,
    paddingTop: 14,
    textTransform: "uppercase",
  },
  modeBadge: {
    backgroundColor: "rgba(181, 118, 20, 0.12)",
    borderColor: "rgba(181, 118, 20, 0.28)",
    borderRadius: 4,
    borderWidth: 1,
    color: "#b57614",
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.2,
    paddingHorizontal: 8,
    paddingVertical: 2,
    textTransform: "uppercase",
  },
  title: {
    color: "#1b1f24",
    fontFamily: "Merriweather",
    fontSize: 32,
    fontWeight: "700",
    letterSpacing: -0.6,
    lineHeight: 38,
  },
});
