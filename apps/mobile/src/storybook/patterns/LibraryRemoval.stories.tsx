import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import type { LibraryEntryRemovalSelection } from "@lumoralingo/shared";
import { LibraryEntryRemovalSheet } from "../../components/library/LibraryEntryRemovalSheet";
import { StyledPressable } from "../../components/ui/StyledPressable";
import { useMobileTheme } from "../../theme/mobileThemeContext";

export default {
  title: "Patterns/Mobile/Library Removal",
  parameters: { layout: "fullscreen" },
};

function RemovalPreview({
  phase = "confirmation",
}: {
  phase?: "confirmation" | "busy" | "failure";
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const [selection, setSelection] =
    useState<LibraryEntryRemovalSelection | null>(() => ({
      target: {
        kind: "reading",
        itemId: "storybook-book",
        title: "A Quiet Garden — 静かな庭",
      },
      signal: new AbortController().signal,
    }));
  const [busy, setBusy] = useState(phase === "busy");
  // Release this demonstration state so a native Modal cannot trap Storybook.
  // There is no network, auth owner or actual mutation in this fixture.
  useEffect(() => {
    if (!busy) return;
    const timer = setTimeout(() => setBusy(false), 6000);
    return () => clearTimeout(timer);
  }, [busy]);
  return (
    <View style={[styles.root, { backgroundColor: colors.surface.canvas }]}>
      <StyledPressable
        accessibilityRole="button"
        style={styles.trigger}
        onPress={() => {
          setSelection({
            target: {
              kind: "reading",
              itemId: "storybook-book",
              title: "A Quiet Garden — 静かな庭",
            },
            signal: new AbortController().signal,
          });
          setBusy(phase === "busy");
        }}
      >
        <Text style={{ color: colors.text.primary }}>
          {t("content:libraryRemoval.action")}
        </Text>
      </StyledPressable>
      <LibraryEntryRemovalSheet
        data={{ selection, isRemoving: busy, failed: phase === "failure" }}
        actions={{
          request: () => {},
          cancel: () => setSelection(null),
          confirm: async () => {
            setSelection(null);
          },
        }}
      />
    </View>
  );
}
const styles = StyleSheet.create({
  root: { flex: 1, padding: 24 },
  trigger: { minHeight: 44, justifyContent: "center", paddingHorizontal: 16 },
});
export const ConfirmationLight = {
  parameters: { theme: "light" },
  render: () => <RemovalPreview />,
};
export const ConfirmationDark = {
  parameters: { theme: "dark" },
  render: () => <RemovalPreview />,
};
export const RemovingLight = {
  parameters: { theme: "light" },
  render: () => <RemovalPreview phase="busy" />,
};
export const RemovingDark = {
  parameters: { theme: "dark" },
  render: () => <RemovalPreview phase="busy" />,
};
export const RetryLight = {
  parameters: { theme: "light" },
  render: () => <RemovalPreview phase="failure" />,
};
export const RetryDark = {
  parameters: { theme: "dark" },
  render: () => <RemovalPreview phase="failure" />,
};
