import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import type { LocaleFormatter } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  BookOpen,
  Brain,
  ChevronDown,
  Clock3,
  Link2,
} from "lucide-react-native";

import { radiusTokens, rgbaToken } from "../../styles/tokens";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";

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
  in_review_queue: boolean;
  source_types: string[];
  next_due_at?: string | null;
  review_count: number;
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

const formatDate = (
  value: string | null | undefined,
  formatter: LocaleFormatter,
  fallback: string,
) =>
  (value ? formatter.formatInstant(value, { dateStyle: "medium" }) : "") ||
  fallback;

export function WeakPointItemCard({
  item,
  expanded,
  expandedContextKeys = new Set<string>(),
  onToggleExpanded,
  onToggleContextExpanded,
}: WeakPointItemCardProps) {
  const { colors } = useMobileTheme();
  const { formatter, t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const itemKey = getWeakPointItemKey(item);
  const typeStyles =
    item.item_type === "phrase"
      ? {
          badge: themedStyles.infoBadge,
          text: themedStyles.infoBadgeText,
        }
      : {
          badge: themedStyles.primaryBadge,
          text: themedStyles.primaryBadgeText,
        };

  return (
    <TouchableOpacity
      activeOpacity={0.9}
      onPress={() => onToggleExpanded(itemKey)}
      className="mb-3 rounded-xl border bg-surface-card p-4"
      style={themedStyles.card}
    >
      <View className="mb-2 flex-row items-center justify-between">
        <View className="flex-row items-center gap-2">
          <View className="rounded px-2 py-0.5" style={typeStyles.badge}>
            <Text
              className="text-[10px] font-bold uppercase"
              style={typeStyles.text}
            >
              {t(
                item.item_type === "phrase"
                  ? "learning:weakPoints.types.phraseShort"
                  : "learning:weakPoints.types.wordShort",
              )}
            </Text>
          </View>
          {item.in_review_queue ? (
            <View
              className="rounded px-2 py-0.5"
              style={themedStyles.warningBadge}
            >
              <Text
                className="text-[10px] font-bold uppercase"
                style={themedStyles.warningBadgeText}
              >
                {t("learning:weakPoints.item.inQueue")}
              </Text>
            </View>
          ) : null}
        </View>

        <View className="items-end">
          <Text
            className="font-mono text-[11px]"
            style={themedStyles.mutedText}
          >
            {t("learning:weakPoints.item.encounters", {
              formattedCount: formatter.formatNumber(item.encounter_count),
            })}
          </Text>
          <View className="mt-1 flex-row items-center">
            <Text className="mr-1 text-[10px]" style={themedStyles.mutedText}>
              {t("learning:weakPoints.item.details")}
            </Text>
            <ChevronDown
              size={12}
              color={colors.text.muted}
              style={
                expanded
                  ? themedStyles.chevronExpanded
                  : themedStyles.chevronCollapsed
              }
            />
          </View>
        </View>
      </View>

      <Text className="mb-1 font-serif text-lg" style={themedStyles.titleText}>
        {item.text}
      </Text>

      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <Text className="text-xs" style={themedStyles.mutedText}>
          {formatDate(
            item.last_seen_at,
            formatter,
            t("learning:weakPoints.item.noDate"),
          )}
        </Text>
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
  const { colors } = useMobileTheme();
  const { formatter, t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  return (
    <View className="mt-3 border-t pt-3" style={themedStyles.detailsSection}>
      <View className="mb-3 flex-row flex-wrap gap-2">
        {item.source_types.map((source) => (
          <View
            key={`${itemKey}:${source}`}
            className="rounded-full border bg-surface-canvas px-2 py-1"
            style={themedStyles.sourcePill}
          >
            <Text
              className="text-[10px] font-bold uppercase"
              style={themedStyles.secondaryText}
            >
              {source}
            </Text>
          </View>
        ))}
      </View>

      <View className="mb-3 flex-row flex-wrap gap-3">
        <View className="flex-row items-center">
          <Brain size={12} color={colors.text.muted} />
          <Text className="ml-1 text-xs" style={themedStyles.mutedText}>
            {t("learning:weakPoints.item.reviewsMobile", {
              count: formatter.formatNumber(item.review_count),
            })}
          </Text>
        </View>
        {item.next_due_at ? (
          <View className="flex-row items-center">
            <Clock3 size={12} color={colors.text.muted} />
            <Text className="ml-1 text-xs" style={themedStyles.mutedText}>
              {t("learning:weakPoints.item.nextMobile", {
                date: formatDate(
                  item.next_due_at,
                  formatter,
                  t("learning:weakPoints.item.noDate"),
                ),
              })}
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
        <Text className="text-xs" style={themedStyles.mutedText}>
          {t("learning:weakPoints.item.noContexts")}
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
  const { colors } = useMobileTheme();
  const { formatter, t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const needsTruncation =
    context.context_sentence.length > CONTEXT_PREVIEW_LIMIT;
  const sentence =
    !expanded && needsTruncation
      ? `${context.context_sentence.slice(0, CONTEXT_PREVIEW_LIMIT)}...`
      : context.context_sentence;

  return (
    <View
      className="mb-2 rounded-lg border bg-surface-canvas p-3"
      style={themedStyles.contextCard}
    >
      <View className="mb-2 flex-row items-center justify-between">
        <Text
          className="text-[10px] font-bold uppercase"
          style={themedStyles.mutedText}
        >
          {context.source_type}
        </Text>
        <Text className="text-[10px]" style={themedStyles.mutedText}>
          {formatDate(
            context.seen_at,
            formatter,
            t("learning:weakPoints.item.noDate"),
          )}
        </Text>
      </View>
      {context.source_id ? (
        <View className="mb-2 flex-row items-center">
          <Link2 size={12} color={colors.text.muted} />
          <Text
            className="ml-1 flex-1 text-[11px]"
            numberOfLines={1}
            style={themedStyles.mutedText}
          >
            {context.source_id}
          </Text>
        </View>
      ) : null}
      <Text className="text-sm leading-6" style={themedStyles.secondaryText}>
        {sentence}
      </Text>
      {needsTruncation ? (
        <TouchableOpacity
          className="mt-2 self-start"
          onPress={onToggleExpanded}
          disabled={!onToggleExpanded}
        >
          <Text
            className="text-xs font-semibold"
            style={themedStyles.primaryText}
          >
            {t(
              expanded
                ? "learning:weakPoints.item.showLess"
                : "learning:weakPoints.item.showMore",
            )}
          </Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

export function WeakPointsEmptyState() {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  return (
    <View className="items-center py-20">
      <BookOpen size={44} color={colors.text.muted} />
      <Text className="mt-4" style={themedStyles.mutedText}>
        {t("learning:weakPoints.empty")}
      </Text>
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  card: {
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
    borderRadius: radiusTokens.lg,
  },
  chevronCollapsed: {
    transform: [{ rotate: "0deg" }],
  },
  chevronExpanded: {
    transform: [{ rotate: "180deg" }],
  },
  contextCard: {
    backgroundColor: colors.surface.canvas,
    borderColor: colors.border.default,
    borderRadius: radiusTokens.md,
  },
  detailsSection: {
    borderTopColor: colors.border.default,
  },
  infoBadge: {
    backgroundColor: rgbaToken(colors.action.infoBgRgb, 0.12),
    borderRadius: radiusTokens.sm,
  },
  infoBadgeText: {
    color: colors.action.infoBg,
  },
  infoText: {
    color: colors.status.info,
  },
  mutedText: {
    color: colors.text.muted,
  },
  primaryBadge: {
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.1),
    borderRadius: radiusTokens.sm,
  },
  primaryBadgeText: {
    color: colors.action.primaryBg,
  },
  primaryText: {
    color: colors.action.primaryBg,
  },
  secondaryText: {
    color: colors.text.secondary,
  },
  sourcePill: {
    backgroundColor: colors.surface.canvas,
    borderColor: colors.border.default,
    borderRadius: radiusTokens.xl,
  },
  titleText: {
    color: colors.text.primary,
  },
  warningBadge: {
    backgroundColor: rgbaToken(colors.status.warningRgb, 0.14),
    borderRadius: radiusTokens.sm,
  },
  warningBadgeText: {
    color: colors.status.warning,
  },
}));
