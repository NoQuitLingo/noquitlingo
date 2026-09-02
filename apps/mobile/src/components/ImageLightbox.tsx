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
import { colorTokens, rgbaToken } from "../styles/tokens";

const styles = StyleSheet.create({
  scrim: {
    backgroundColor: colorTokens.overlay.scrim,
  },
  closeButton: {
    backgroundColor: rgbaToken(colorTokens.overlay.whiteRgb, 0.2),
  },
  captionShell: {
    backgroundColor: rgbaToken(colorTokens.overlay.scrimRgb, 0.7),
  },
  captionText: {
    color: colorTokens.text.inverse,
  },
});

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
        style={styles.scrim}
      >
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Close image preview"
          onPress={onClose}
          className="absolute top-12 right-6 z-50 p-2 rounded-full"
          style={styles.closeButton}
        >
          <X size={24} color={colorTokens.text.inverse} />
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
            style={styles.captionShell}
          >
            <Text
              className="text-center text-sm leading-5"
              style={styles.captionText}
            >
              {caption}
            </Text>
          </View>
        ) : null}
      </View>
    </Modal>
  );
}
