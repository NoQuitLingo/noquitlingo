import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { GraduationCap, X } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";

import { ForwardChevronIcon } from "../../../components/ui/DirectionalIcons";
import { NativeBottomSheet } from "../../../components/ui/NativeBottomSheet";
import { ToolsToggleButton } from "../../../components/ui/ToolsToggleButton";
import { createThemedStyles } from "../../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";

export function ReadingMoreMenu({
  studySourceId,
  onOpenSentenceStudy,
}: {
  studySourceId: string;
  onOpenSentenceStudy: () => void;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(menuStyles);
  const [menu, setMenu] = useState<{
    sourceId: string;
    phase: "presented" | "study";
  } | null>(null);
  const visible =
    menu?.sourceId === studySourceId && menu.phase === "presented";
  const title = t("reading:actions.readerActions");

  const handleDismiss = () => {
    setMenu(null);
    // Navigate only after the sheet has closed and the chapter is still current.
    if (menu?.sourceId === studySourceId && menu.phase === "study") {
      onOpenSentenceStudy();
    }
  };

  return (
    <>
      <ToolsToggleButton
        accessibilityLabel={title}
        expanded={visible}
        onPress={() => setMenu({ sourceId: studySourceId, phase: "presented" })}
        outlined
        testID="reading-more-toggle"
      />
      <NativeBottomSheet
        visible={visible}
        onDismiss={handleDismiss}
        maxDynamicHeightRatio={0.65}
      >
        <ScrollView
          accessibilityViewIsModal
          contentContainerStyle={styles.content}
          nestedScrollEnabled
        >
          <View style={styles.header}>
            <Text accessibilityRole="header" style={styles.title}>
              {title}
            </Text>
            <Pressable
              accessibilityLabel={t("common:actions.close")}
              accessibilityRole="button"
              onPress={() => setMenu(null)}
              style={styles.close}
            >
              <X size={19} color={colors.text.secondary} />
            </Pressable>
          </View>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              if (visible) setMenu({ sourceId: studySourceId, phase: "study" });
            }}
            style={styles.action}
            testID="reading-more-sentence-study"
          >
            <GraduationCap size={19} color={colors.text.secondary} />
            <Text style={styles.actionLabel}>
              {t("learning:sentenceStudy.title")}
            </Text>
            <ForwardChevronIcon size={17} color={colors.text.secondary} />
          </Pressable>
        </ScrollView>
      </NativeBottomSheet>
    </>
  );
}

const menuStyles = createThemedStyles(({ colors }) => ({
  content: {
    paddingHorizontal: 20,
    paddingTop: 6,
    paddingBottom: 24,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginBottom: 12,
  },
  title: {
    flex: 1,
    color: colors.text.primary,
    fontSize: 18,
    fontWeight: "700",
  },
  close: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  action: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  actionLabel: {
    flex: 1,
    color: colors.text.primary,
    fontSize: 15,
  },
}));
