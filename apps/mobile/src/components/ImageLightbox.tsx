import { useI18n } from "@lumoralingo/i18n/react";
import React from "react";
import {
  Modal,
  View,
  Image,
  TouchableOpacity,
  Dimensions,
  Text,
  StyleSheet,
} from "react-native";
import { X } from "lucide-react-native";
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
  if (!imageUrl) return null;

  return (
    <Modal
      visible={visible}
      transparent={true}
      animationType="fade"
      onRequestClose={onClose}
    >
      <View
        accessibilityViewIsModal
        className="flex-1 justify-center items-center"
        style={themedStyles.scrim}
      >
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={t("reading:actions.closeImagePreview")}
          onPress={onClose}
          className="absolute top-12 right-6 z-50 p-2 rounded-full"
          style={themedStyles.closeButton}
        >
          <X size={24} color={colors.text.inverse} />
        </TouchableOpacity>

        <Image
          source={{ uri: imageUrl }}
          accessibilityLabel={altText || undefined}
          style={{
            width: Dimensions.get("window").width,
            height: Dimensions.get("window").height,
          }}
          resizeMode="contain"
        />
        {caption ? (
          <View
            className="absolute bottom-10 left-6 right-6 rounded-xl p-3"
            style={themedStyles.captionShell}
          >
            <Text
              className="text-center text-sm leading-5"
              style={themedStyles.captionText}
            >
              {caption}
            </Text>
          </View>
        ) : null}
      </View>
    </Modal>
  );
}
