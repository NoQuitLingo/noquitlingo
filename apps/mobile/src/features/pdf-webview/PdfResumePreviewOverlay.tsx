import { useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useI18n } from "@lumoralingo/i18n/react";
import type { PdfResumePreview } from "@lumoralingo/shared/pdf-reader";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";

/** Loading-only image. Never advertises lookup/selection or reader readiness. */
export function PdfResumePreviewOverlay({
  preview,
  onError,
}: {
  preview: PdfResumePreview;
  onError(): void;
}) {
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const [displayed, setDisplayed] = useState(false);
  return (
    <View
      style={[
        themedStyles.overlay,
        { top: insets.top, left: insets.left, right: insets.right },
      ]}
      pointerEvents="auto"
      accessibilityState={{ busy: true }}
      testID={
        displayed
          ? "native-pdf-resume-preview-displayed"
          : "native-pdf-resume-preview-loading"
      }
    >
      <View style={themedStyles.status}>
        <ActivityIndicator color={colors.action.primaryBg} size="small" />
        <Text style={themedStyles.text}>{t("content:pdf.loading")}</Text>
      </View>
      <View style={themedStyles.page}>
        <Image
          testID="native-pdf-resume-preview-image"
          source={{ uri: preview.file.uri }}
          style={{ width: "100%", aspectRatio: preview.width / preview.height }}
          contentFit="contain"
          cachePolicy="memory"
          recyclingKey={preview.resourceKey}
          accessible={false}
          onDisplay={() => setDisplayed(true)}
          onError={onError}
        />
      </View>
    </View>
  );
}
const styles = createThemedStyles(({ colors }) => ({
  overlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: colors.surface.canvas,
  },
  status: {
    height: 56,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  text: { color: colors.text.muted, fontSize: 13, fontWeight: "600" },
  page: { paddingHorizontal: 12 },
}));
