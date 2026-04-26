import React from "react";
import {
  Modal,
  View,
  Image,
  TouchableOpacity,
  Dimensions,
  Text,
} from "react-native";
import { X } from "lucide-react-native";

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
      <View className="flex-1 bg-black justify-center items-center">
        <TouchableOpacity
          onPress={onClose}
          className="absolute top-12 right-6 z-50 p-2 bg-white/20 rounded-full"
        >
          <X size={24} color="white" />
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
          <View className="absolute bottom-10 left-6 right-6 rounded-xl bg-black/70 p-3">
            <Text className="text-white text-center text-sm leading-5">
              {caption}
            </Text>
          </View>
        ) : null}
      </View>
    </Modal>
  );
}
