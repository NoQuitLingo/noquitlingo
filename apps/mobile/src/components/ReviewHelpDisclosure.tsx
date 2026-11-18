import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import { useHelpDisclosure } from "@lumoralingo/shared";

export function ReviewHelpDisclosure({
  identity,
  available = true,
  onExpose,
  children,
}: {
  identity: string | null;
  available?: boolean;
  onExpose?: (eventId: string) => Promise<boolean>;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const disclosure = useHelpDisclosure({ identity, available, onExpose });
  if (disclosure.allowed) return <>{children}</>;
  return (
    <View accessibilityLiveRegion="polite" className="items-center gap-3 p-4">
      {disclosure.failed ? (
        <>
          <Text className="text-sm text-text-secondary">
            {t("dictionary:cache.readFailed")}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => void disclosure.admit()}
          >
            <Text className="text-action-primary-bg">
              {t("common:actions.retry")}
            </Text>
          </Pressable>
        </>
      ) : (
        <ActivityIndicator />
      )}
    </View>
  );
}
