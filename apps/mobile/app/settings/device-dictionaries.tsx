import { useState } from "react";
import { ScrollView, Text, Pressable } from "react-native";
import { useRouter } from "expo-router";
import { useI18n } from "@noquitlingo/i18n/react";
import { isLocalDictionaryAvailable } from "../../modules/local-dictionaries";
import { DeviceDictionarySettings } from "../../src/features/settings/DeviceDictionarySettings";
import { useMobileTheme } from "../../src/theme/mobileThemeContext";
/** Contains only native device-profile management. No account controls, remote
 * discovery, or authentication/entitlement-dependent actions are mounted. */
export default function DeviceDictionariesScreen() {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const router = useRouter();
  const [dragging, setDragging] = useState(false);
  if (!isLocalDictionaryAvailable()) return null;
  return (
    <ScrollView
      scrollEnabled={!dragging}
      style={{ flex: 1, backgroundColor: colors.surface.canvas }}
      contentContainerStyle={{ padding: 16, paddingTop: 48, paddingBottom: 48 }}
    >
      <Pressable
        accessibilityRole="button"
        style={{ padding: 12 }}
        onPress={() =>
          router.canGoBack() ? router.back() : router.replace("/auth/login")
        }
      >
        <Text style={{ color: colors.action.primaryBg }}>
          {t("common:actions.back")}
        </Text>
      </Pressable>
      <DeviceDictionarySettings onDragActiveChange={setDragging} />
    </ScrollView>
  );
}
