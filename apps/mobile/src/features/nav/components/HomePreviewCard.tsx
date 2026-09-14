import { useI18n } from "@lumoralingo/i18n/react";
import { useStagedPreview } from "@lumoralingo/shared";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { CoverCard } from "../../../components/nav/NavCards";
import { useActiveMobilePersistenceScopeKey } from "../../../lib/useActiveMobilePersistenceScopeKey";
import type { SourceCard } from "../navTypes";

const identity = (source: SourceCard) =>
  JSON.stringify([source.id, source.coverImage]);

export function HomePreviewCard({
  source,
  imageAuthToken,
  onOpenSource,
  resolveRenderCoverUri,
}: {
  source: SourceCard;
  imageAuthToken: string | null;
  onOpenSource: (source: SourceCard) => void;
  resolveRenderCoverUri: (uri?: string | null) => string | null;
}) {
  const { t } = useI18n();
  const scope = useActiveMobilePersistenceScopeKey();
  const { data, actions } = useStagedPreview(source, identity(source), scope);
  const layers = data.pending ? [data.shown, data.pending] : [data.shown];
  return (
    <View>
      {layers.map((item) => {
        const pending = identity(item) !== data.shownIdentity;
        return (
          <View
            key={identity(item)}
            style={pending ? styles.pending : undefined}
            pointerEvents={pending ? "none" : "auto"}
            accessibilityElementsHidden={pending}
            importantForAccessibility={pending ? "no-hide-descendants" : "auto"}
          >
            <TouchableOpacity
              accessibilityLabel={t("navigation:dashboard.a11y.openSource", {
                title: item.title,
              })}
              accessibilityRole="button"
              activeOpacity={0.78}
              disabled={pending || item.isProblem}
              onPress={() => onOpenSource(item)}
            >
              <CoverCard
                title={item.title}
                subtitle={item.subtitle}
                coverGlyph={item.coverGlyph}
                coverImage={resolveRenderCoverUri(item.coverImage) ?? undefined}
                imageAuthToken={imageAuthToken}
                toneIndex={item.toneIndex}
                typeLabel={item.sourceType.toUpperCase()}
                problemLabel={
                  item.isProblem
                    ? t("navigation:dashboard.source.failed")
                    : undefined
                }
                recyclingKey={item.id}
                showBorder={false}
                onCoverReady={pending ? actions.ready : undefined}
              />
              <View className="mt-2 min-h-[44px]">
                <Text
                  className="text-text-primary text-xs font-bold"
                  numberOfLines={2}
                >
                  {item.title}
                </Text>
                <Text
                  className="text-text-muted text-[11px] mt-0.5"
                  numberOfLines={1}
                >
                  {item.subtitle}
                </Text>
              </View>
            </TouchableOpacity>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  pending: { ...StyleSheet.absoluteFill, opacity: 0 },
});
