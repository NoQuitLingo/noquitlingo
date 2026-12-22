import { useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { useI18n } from "@noquitlingo/i18n/react";
import { Image } from "expo-image";
import type { PdfResumePreview } from "@noquitlingo/shared/pdf-reader";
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
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const [displayed, setDisplayed] = useState(false);
  return (
    <View
      style={themedStyles.overlay}
      pointerEvents="auto"
      accessibilityState={{ busy: true }}
      testID={
        displayed
          ? "native-pdf-resume-preview-displayed"
          : "native-pdf-resume-preview-loading"
      }
    >
      {/* The native reader already owns all safe edges. Match the WebView's
          12pt gutters and 150% fit cap without resizing for the busy label. */}
      <View style={[themedStyles.page, { maxWidth: preview.width * 1.5 }]}>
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
      <View style={themedStyles.status}>
        <ActivityIndicator color={colors.action.primaryBg} size="small" />
        <Text style={themedStyles.text}>{t("content:pdf.loading")}</Text>
      </View>
    </View>
  );
}
const styles = createThemedStyles(({ colors }) => ({
  overlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: colors.surface.canvas,
    paddingHorizontal: 12,
    overflow: "hidden",
  },
  status: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    minHeight: 56,
    backgroundColor: colors.surface.canvas,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  text: { color: colors.text.muted, fontSize: 13, fontWeight: "600" },
  page: { width: "100%", alignSelf: "center" },
}));
