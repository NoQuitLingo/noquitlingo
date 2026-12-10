import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { BookOpen, GraduationCap, X } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";

import { ForwardChevronIcon } from "../../../components/ui/DirectionalIcons";
import { NativeBottomSheet } from "../../../components/ui/NativeBottomSheet";
import { ToolsToggleButton } from "../../../components/ui/ToolsToggleButton";
import { ReadingToolbarSpotlight } from "./ReadingToolbarSpotlight";
import { createThemedStyles } from "../../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";

export function ReadingMoreMenu({
  studySourceId,
  onOpenSentenceStudy,
  onOpenGuide,
  spotlight,
  onDismiss,
}: {
  studySourceId: string | null;
  onOpenSentenceStudy: () => void;
  onOpenGuide?: () => void;
  spotlight?: boolean;
  onDismiss?: () => void;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(menuStyles);
  const [menu, setMenu] = useState<{
    sourceId: string | null;
    phase: "presented" | "closing" | "study" | "guide";
  } | null>(null);
  const visible =
    menu?.sourceId === studySourceId && menu.phase === "presented";
  const title = t("reading:actions.readerActions");

  const handleDismiss = () => {
    setMenu(null);
    // Open the next surface after the sheet has closed.
    if (menu?.sourceId !== studySourceId) return;
    if (menu.phase === "study") onOpenSentenceStudy();
    else if (menu.phase === "guide") onOpenGuide?.();
    else onDismiss?.();
  };

  return (
    <>
      <ReadingToolbarSpotlight focused={spotlight}>
        <ToolsToggleButton
          accessibilityLabel={title}
          expanded={visible}
          onPress={() =>
            setMenu({ sourceId: studySourceId, phase: "presented" })
          }
          outlined
          testID="reading-more-toggle"
        />
      </ReadingToolbarSpotlight>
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
              onPress={() =>
                setMenu({ sourceId: studySourceId, phase: "closing" })
              }
              style={styles.close}
            >
              <X size={19} color={colors.text.secondary} />
            </Pressable>
          </View>
          {studySourceId ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                if (visible)
                  setMenu({ sourceId: studySourceId, phase: "study" });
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
          ) : null}
          {onOpenGuide ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                if (visible)
                  setMenu({ sourceId: studySourceId, phase: "guide" });
              }}
              style={styles.action}
              testID="reading-more-guide"
            >
              <BookOpen size={19} color={colors.text.secondary} />
              <Text style={styles.actionLabel}>{t("reading:guide.title")}</Text>
              <ForwardChevronIcon size={17} color={colors.text.secondary} />
            </Pressable>
          ) : null}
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
