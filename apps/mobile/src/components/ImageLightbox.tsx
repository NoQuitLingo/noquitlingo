import { useI18n } from "@noquitlingo/i18n/react";
import React from "react";
import {
  Modal,
  View,
  Image,
  TouchableOpacity,
  Text,
  ScrollView,
} from "react-native";
import { X } from "lucide-react-native";
import { modalSupportedOrientations, useModalInsets } from "./ui/modalLayout";
import { rgbaToken } from "../styles/tokens";
import { useMobileTheme, useThemedStyles } from "../theme/mobileThemeContext";
import { createThemedStyles } from "../theme/mobileTheme";

const styles = createThemedStyles(({ colors }) => ({
  scrim: {
    backgroundColor: colors.overlay.scrim,
  },
  closeButton: {
    backgroundColor: rgbaToken(colors.overlay.whiteRgb, 0.2),
  },
  captionShell: {
    backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.7),
  },
  captionText: {
    color: colors.text.inverse,
  },
}));

interface Props {
  visible: boolean;
  imageUrl: string | null;
  altText?: string | null;
  caption?: string | null;
  onClose: () => void;
}

export default function ImageLightbox({
  visible,
  imageUrl,
  altText,
  caption,
  onClose,
}: Props) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const { top, bottom, sidePadding } = useModalInsets();
  if (!imageUrl) return null;

  return (
    <Modal
      supportedOrientations={modalSupportedOrientations}
      visible={visible}
      transparent={true}
      animationType="fade"
      onRequestClose={onClose}
    >
      <View
        accessibilityViewIsModal
        className="flex-1 justify-center items-center"
        style={[
          themedStyles.scrim,
          sidePadding,
          sidePadding && { paddingTop: top, paddingBottom: bottom },
        ]}
      >
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={t("reading:actions.closeImagePreview")}
          onPress={onClose}
          className="absolute z-50 p-3 rounded-full"
          style={[
            themedStyles.closeButton,
            sidePadding
              ? {
                  top: Math.max(48, top),
                  end: Math.max(24, sidePadding.paddingEnd),
                }
              : { top: 48, right: 24 },
          ]}
        >
          <X size={24} color={colors.text.inverse} />
        </TouchableOpacity>

        <Image
          source={{ uri: imageUrl }}
          accessibilityLabel={altText || undefined}
          style={{ width: "100%", flex: 1 }}
          resizeMode="contain"
        />
        {caption ? (
          <ScrollView
            className="rounded-xl"
            style={[
              themedStyles.captionShell,
              {
                maxHeight: "32%",
                flexGrow: 0,
                marginHorizontal: 24,
                marginBottom: 16,
              },
            ]}
            contentContainerStyle={{ padding: 12 }}
          >
            <Text
              className="text-center text-sm leading-5"
              style={themedStyles.captionText}
            >
              {caption}
            </Text>
          </ScrollView>
        ) : null}
      </View>
    </Modal>
  );
}
