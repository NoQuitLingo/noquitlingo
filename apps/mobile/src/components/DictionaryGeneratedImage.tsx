import React from "react";
import { Image, StyleSheet } from "react-native";

interface DictionaryGeneratedImageProps {
  imageUrl: string;
  altText: string;
}

export function DictionaryGeneratedImage({
  imageUrl,
  altText,
}: DictionaryGeneratedImageProps) {
  return (
    <Image
      testID="dictionary-generated-image"
      source={{ uri: imageUrl }}
      accessibilityLabel={altText}
      resizeMode="cover"
      style={styles.image}
    />
  );
}

const styles = StyleSheet.create({
  image: {
    width: "100%",
    height: 180,
    borderRadius: 8,
  },
});
