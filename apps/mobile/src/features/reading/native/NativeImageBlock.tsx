import React from "react";
import { Image, Pressable, Text, View } from "react-native";
import type { NativeImageNode } from "./types";
import { colorTokens } from "../../../styles/tokens";

const DEFAULT_IMAGE_ASPECT_RATIO = 1.6;

const toValidAspectRatio = (widthValue?: number, heightValue?: number) => {
  const width = Number(widthValue ?? 0);
  const height = Number(heightValue ?? 0);
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  return width / height;
};

const getImageAspectRatio = (node: NativeImageNode): number | null =>
  toValidAspectRatio(node.imageWidth, node.imageHeight);

const normalizeFallbackAspectRatio = (value?: number): number => {
  const ratio = Number(value ?? 0);
  return Number.isFinite(ratio) && ratio > 0
    ? ratio
    : DEFAULT_IMAGE_ASPECT_RATIO;
};

interface NativeImageBlockProps {
  node: NativeImageNode;
  imageUrl: string;
  fallbackAspectRatio?: number;
  resolveMissingDimensions?: boolean;
  onPressImage?: (imageUrl: string, alt?: string, caption?: string) => void;
}

export function NativeImageBlock({
  node,
  imageUrl,
  fallbackAspectRatio,
  resolveMissingDimensions = true,
  onPressImage,
}: NativeImageBlockProps) {
  const metadataAspectRatio = getImageAspectRatio(node);
  const [intrinsicAspectRatio, setIntrinsicAspectRatio] = React.useState<
    number | null
  >(null);

  React.useEffect(() => {
    setIntrinsicAspectRatio(null);

    if (
      metadataAspectRatio !== null ||
      !imageUrl ||
      !resolveMissingDimensions ||
      typeof Image.getSize !== "function"
    ) {
      return;
    }

    let cancelled = false;
    Image.getSize(
      imageUrl,
      (width, height) => {
        const nextAspectRatio = toValidAspectRatio(width, height);
        if (!cancelled && nextAspectRatio !== null) {
          setIntrinsicAspectRatio(nextAspectRatio);
        }
      },
      () => undefined,
    );

    return () => {
      cancelled = true;
    };
  }, [imageUrl, metadataAspectRatio, resolveMissingDimensions]);

  const aspectRatio =
    metadataAspectRatio ??
    intrinsicAspectRatio ??
    normalizeFallbackAspectRatio(fallbackAspectRatio);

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
          borderColor: colorTokens.border.default,
          backgroundColor: colorTokens.surface.raised,
        }}
      >
        <Image
          source={{ uri: imageUrl }}
          accessibilityLabel={node.alt}
          style={{
            width: "100%",
            aspectRatio,
            backgroundColor: colorTokens.border.subtle,
          }}
        />
        {node.caption ? (
          <Text
            style={{
              paddingHorizontal: 12,
              paddingVertical: 10,
              fontSize: 12,
              lineHeight: 18,
              color: colorTokens.text.secondary,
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
