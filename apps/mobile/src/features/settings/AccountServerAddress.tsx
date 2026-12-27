import { Text, View } from "react-native";
import { useI18n } from "@noquitlingo/i18n/react";

export function AccountServerAddress({ address }: { address: string }) {
  const { t } = useI18n();
  return (
    <View className="gap-1 p-4">
      <Text className="text-text-muted text-xs font-semibold">
        {t("settings:server.address")}
      </Text>
      <Text selectable className="text-text-primary text-base">
        {address}
      </Text>
    </View>
  );
}
