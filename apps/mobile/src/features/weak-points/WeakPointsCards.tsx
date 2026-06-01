import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { BookOpen, Brain, ChevronDown, Clock3, Link2 } from "lucide-react-native";

import { colorTokens, radiusTokens, rgbaToken } from "../../styles/tokens";

export type WeakPointItemType = "word" | "phrase";

export interface WeakPointContext {
  source_type: string;
  source_id?: string | null;
  context_sentence: string;
  seen_at: string;
}

export interface WeakPointItem {
  text: string;
  item_type: WeakPointItemType;
  encounter_count: number;
  last_seen_at?: string | null;
  difficulty_score?: number | null;
  in_review_queue: boolean;
  source_types: string[];
  next_review_at?: string | null;
  review_repetition: number;
  sample_contexts: WeakPointContext[];
}

interface WeakPointItemCardProps {
  item: WeakPointItem;
  expanded: boolean;
  expandedContextKeys?: ReadonlySet<string>;
  onToggleExpanded: (key: string) => void;
  onToggleContextExpanded?: (key: string) => void;
}

const CONTEXT_PREVIEW_LIMIT = 180;

export const getWeakPointItemKey = (item: WeakPointItem) =>
  `${item.item_type}:${item.text}`;

const formatDate = (value?: string | null) => {
  if (!value) return "No date";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "No date";
  return date.toLocaleDateString();
};

const getTypeStyles = (itemType: WeakPointItemType) => {
  if (itemType === "phrase") {
    return {
      badge: styles.infoBadge,
      text: styles.infoBadgeText,
    };
  }
  return {
    badge: styles.primaryBadge,
    text: styles.primaryBadgeText,
  };
};

export function WeakPointItemCard({
  item,
  expanded,
  expandedContextKeys = new Set<string>(),
  onToggleExpanded,
  onToggleContextExpanded,
}: WeakPointItemCardProps) {
  const itemKey = getWeakPointItemKey(item);
  const typeStyles = getTypeStyles(item.item_type);

  return (
    <TouchableOpacity
      activeOpacity={0.9}
      onPress={() => onToggleExpanded(itemKey)}
      className="mb-3 rounded-xl border bg-surface-card p-4"
      style={styles.card}
    >
      <View className="mb-2 flex-row items-center justify-between">
        <View className="flex-row items-center gap-2">
          <View className="rounded px-2 py-0.5" style={typeStyles.badge}>
            <Text className="text-[10px] font-bold uppercase" style={typeStyles.text}>
              {item.item_type}
            </Text>
          </View>
          {item.in_review_queue ? (
            <View className="rounded px-2 py-0.5" style={styles.warningBadge}>
              <Text className="text-[10px] font-bold uppercase" style={styles.warningBadgeText}>
                In queue
              </Text>
            </View>
          ) : null}
        </View>

        <View className="items-end">
          <Text className="font-mono text-[11px]" style={styles.mutedText}>
            {item.encounter_count}x
          </Text>
          <View className="mt-1 flex-row items-center">
            <Text className="mr-1 text-[10px]" style={styles.mutedText}>
              Details
            </Text>
            <ChevronDown
              size={12}
              color={colorTokens.text.muted}
              style={expanded ? styles.chevronExpanded : styles.chevronCollapsed}
            />
          </View>
        </View>
      </View>

      <Text className="mb-1 font-serif text-lg" style={styles.titleText}>
        {item.text}
      </Text>

      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <Text className="text-xs" style={styles.mutedText}>
          {formatDate(item.last_seen_at)}
        </Text>
        {item.difficulty_score != null ? (
          <View className="flex-row items-center gap-1">
            <Link2 size={12} color={colorTokens.status.info} />
            <Text className="font-mono text-xs" style={styles.infoText}>
              {item.difficulty_score.toFixed(2)}
            </Text>
          </View>
        ) : null}
      </View>

      {expanded ? (
        <WeakPointExpandedDetails
          item={item}
          itemKey={itemKey}
          expandedContextKeys={expandedContextKeys}
          onToggleContextExpanded={onToggleContextExpanded}
        />
      ) : null}
    </TouchableOpacity>
  );
}

function WeakPointExpandedDetails({
  item,
  itemKey,
  expandedContextKeys,
  onToggleContextExpanded,
}: {
  item: WeakPointItem;
  itemKey: string;
  expandedContextKeys: ReadonlySet<string>;
  onToggleContextExpanded?: (key: string) => void;
}) {
  return (
    <View className="mt-3 border-t pt-3" style={styles.detailsSection}>
      <View className="mb-3 flex-row flex-wrap gap-2">
        {item.source_types.map((source) => (
          <View key={`${itemKey}:${source}`} className="rounded-full border bg-surface-canvas px-2 py-1" style={styles.sourcePill}>
            <Text className="text-[10px] font-bold uppercase" style={styles.secondaryText}>
              {source}
            </Text>
          </View>
        ))}
      </View>

      <View className="mb-3 flex-row flex-wrap gap-3">
        <View className="flex-row items-center">
          <Brain size={12} color={colorTokens.text.muted} />
          <Text className="ml-1 text-xs" style={styles.mutedText}>
            Repetition {item.review_repetition}
          </Text>
        </View>
        {item.next_review_at ? (
          <View className="flex-row items-center">
            <Clock3 size={12} color={colorTokens.text.muted} />
            <Text className="ml-1 text-xs" style={styles.mutedText}>
              Next {formatDate(item.next_review_at)}
            </Text>
          </View>
        ) : null}
      </View>

      {item.sample_contexts.length > 0 ? (
        <View>
          {item.sample_contexts.map((context, index) => {
            const contextKey = `${itemKey}:ctx:${index}`;
            const contextExpanded = expandedContextKeys.has(contextKey);
            return (
              <WeakPointContextCard
                key={contextKey}
                context={context}
                expanded={contextExpanded}
                onToggleExpanded={
                  onToggleContextExpanded
                    ? () => onToggleContextExpanded(contextKey)
                    : undefined
                }
              />
            );
          })}
        </View>
      ) : (
        <Text className="text-xs" style={styles.mutedText}>
          No sample contexts available yet.
        </Text>
      )}
    </View>
  );
}

function WeakPointContextCard({
  context,
  expanded,
  onToggleExpanded,
}: {
  context: WeakPointContext;
  expanded: boolean;
  onToggleExpanded?: () => void;
}) {
  const needsTruncation = context.context_sentence.length > CONTEXT_PREVIEW_LIMIT;
  const sentence =
    !expanded && needsTruncation
      ? `${context.context_sentence.slice(0, CONTEXT_PREVIEW_LIMIT)}...`
      : context.context_sentence;

  return (
    <View className="mb-2 rounded-lg border bg-surface-canvas p-3" style={styles.contextCard}>
      <View className="mb-2 flex-row items-center justify-between">
        <Text className="text-[10px] font-bold uppercase" style={styles.mutedText}>
          {context.source_type}
        </Text>
        <Text className="text-[10px]" style={styles.mutedText}>
          {formatDate(context.seen_at)}
        </Text>
      </View>
      {context.source_id ? (
        <View className="mb-2 flex-row items-center">
          <Link2 size={12} color={colorTokens.text.muted} />
          <Text className="ml-1 flex-1 text-[11px]" numberOfLines={1} style={styles.mutedText}>
            {context.source_id}
          </Text>
        </View>
      ) : null}
      <Text className="text-sm leading-6" style={styles.secondaryText}>
        {sentence}
      </Text>
      {needsTruncation ? (
        <TouchableOpacity className="mt-2 self-start" onPress={onToggleExpanded} disabled={!onToggleExpanded}>
          <Text className="text-xs font-semibold" style={styles.primaryText}>
            {expanded ? "Show less" : "Show more"}
          </Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

export function WeakPointsEmptyState() {
  return (
    <View className="items-center py-20">
      <BookOpen size={44} color={colorTokens.text.muted} />
      <Text className="mt-4" style={styles.mutedText}>
        No weak points found
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colorTokens.surface.card,
    borderColor: colorTokens.border.default,
    borderRadius: radiusTokens.lg,
  },
  chevronCollapsed: {
    transform: [{ rotate: "0deg" }],
  },
  chevronExpanded: {
    transform: [{ rotate: "180deg" }],
  },
  contextCard: {
    backgroundColor: colorTokens.surface.canvas,
    borderColor: colorTokens.border.default,
    borderRadius: radiusTokens.md,
  },
  detailsSection: {
    borderTopColor: colorTokens.border.default,
  },
  infoBadge: {
    backgroundColor: rgbaToken(colorTokens.action.infoBgRgb, 0.12),
    borderRadius: radiusTokens.sm,
  },
  infoBadgeText: {
    color: colorTokens.action.infoBg,
  },
  infoText: {
    color: colorTokens.status.info,
  },
  mutedText: {
    color: colorTokens.text.muted,
  },
  primaryBadge: {
    backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.1),
    borderRadius: radiusTokens.sm,
  },
  primaryBadgeText: {
    color: colorTokens.action.primaryBg,
  },
  primaryText: {
    color: colorTokens.action.primaryBg,
  },
  secondaryText: {
    color: colorTokens.text.secondary,
  },
  sourcePill: {
    backgroundColor: colorTokens.surface.canvas,
    borderColor: colorTokens.border.default,
    borderRadius: radiusTokens.xl,
  },
  titleText: {
    color: colorTokens.text.primary,
  },
  warningBadge: {
    backgroundColor: rgbaToken(colorTokens.status.warningRgb, 0.14),
    borderRadius: radiusTokens.sm,
  },
  warningBadgeText: {
    color: colorTokens.status.warning,
  },
});
