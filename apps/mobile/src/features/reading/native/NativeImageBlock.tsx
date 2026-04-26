import React from "react";
import { Image, Pressable, Text, View } from "react-native";
import type { NativeImageNode } from "./types";

interface NativeImageBlockProps {
  node: NativeImageNode;
  imageUrl: string;
  onPressImage?: (imageUrl: string, alt?: string, caption?: string) => void;
}

export function NativeImageBlock({
  node,
  imageUrl,
  onPressImage,
}: NativeImageBlockProps) {
  return (
    <View style={{ paddingHorizontal: 20, paddingVertical: 14 }}>
      <Pressable
        testID={`image-${node.blockIndex}`}
        onPress={
          onPressImage
            ? () => onPressImage(imageUrl, node.alt, node.caption)
            : undefined
        }
        style={{
          overflow: "hidden",
          borderRadius: 16,
          borderWidth: 1,
          borderColor: "#dde1e7",
          backgroundColor: "#ffffff",
        }}
      >
        <Image
          source={{ uri: imageUrl }}
          accessibilityLabel={node.alt}
          style={{ width: "100%", aspectRatio: 1.6, backgroundColor: "#e5e7eb" }}
        />
        {node.caption ? (
          <Text
            style={{
              paddingHorizontal: 12,
              paddingVertical: 10,
              fontSize: 12,
              lineHeight: 18,
              color: "#4b5563",
              fontStyle: "italic",
            }}
          >
            {node.caption}
          </Text>
        ) : null}
      </Pressable>
    </View>
  );
}

export type { NativeImageBlockProps };
