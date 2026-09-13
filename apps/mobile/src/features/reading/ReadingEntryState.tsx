import React from "react";
import { Text, TouchableOpacity, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { MessageDescriptor } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import type { ReadingProgressDecisionHandle } from "@lumoralingo/shared";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";
import { ReadingProgressConflictControls } from "./ReadingProgressConflictControls";
import { MobileReadingLoadState } from "./native/MobileReadingLoadState";

/** Entry recovery is not a second reader. No text layout or tracking starts
 * until the domain owner has selected its initial position. */
export function ReadingEntryState({
  title,
  error,
  isMigrationBlocked,
  conflict,
  onBack,
  onRetry,
}: {
  title?: string;
  error: MessageDescriptor | null;
  isMigrationBlocked?: boolean;
  conflict?: ReadingProgressDecisionHandle | null;
  onBack: () => void;
  onRetry: () => void | Promise<unknown>;
}) {
  const { t } = useI18n();
  const styles = useThemedStyles(entryStyles);
  if (!conflict)
    return (
      <MobileReadingLoadState
        error={error}
        isMigrationBlocked={isMigrationBlocked}
        onBack={onBack}
        onRetry={() => {
          void onRetry();
        }}
      />
    );
  return (
    <SafeAreaView style={styles.page}>
      <View style={styles.header}>
        <TouchableOpacity
          accessibilityRole="button"
          onPress={onBack}
          style={styles.back}
        >
          <Text style={styles.action}>
            {t("reading:actions.backToLibrary")}
          </Text>
        </TouchableOpacity>
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
      </View>
      <ReadingProgressConflictControls
        conflict={conflict}
        onResolved={onRetry}
      />
    </SafeAreaView>
  );
}

const entryStyles = createThemedStyles(({ colors }) => ({
  page: { flex: 1, backgroundColor: colors.surface.canvas },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 12,
  },
  back: { minHeight: 44, justifyContent: "center", paddingHorizontal: 8 },
  action: { color: colors.action.primaryBg, fontWeight: "600" },
  title: { flex: 1, color: colors.text.primary, fontSize: 16 },
}));
