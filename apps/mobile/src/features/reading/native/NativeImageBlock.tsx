import React from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import type { NativeImageNode } from "./types";

import { useThemedStyles } from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";
const DEFAULT_IMAGE_ASPECT_RATIO = 1.6;

type ImageDimensions = {
  width: number;
  height: number;
};

const toValidDimensions = (
  widthValue?: number,
  heightValue?: number,
): ImageDimensions | null => {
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
  return { width, height };
};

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
  presentation?: "prose" | "page";
  onPressImage?: (imageUrl: string, alt?: string, caption?: string) => void;
}

export function NativeImageBlock({
  node,
  imageUrl,
  fallbackAspectRatio,
  resolveMissingDimensions = true,
  presentation = "prose",
  onPressImage,
}: NativeImageBlockProps) {
  const themedStyles = useThemedStyles(styles);
  const metadataDimensions = React.useMemo(
    () => toValidDimensions(node.imageWidth, node.imageHeight),
    [node.imageHeight, node.imageWidth],
  );
  const [resolvedDimensions, setResolvedDimensions] =
    React.useState<ImageDimensions | null>(null);

  React.useEffect(() => {
    setResolvedDimensions(null);

    if (
      metadataDimensions !== null ||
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
        const nextDimensions = toValidDimensions(width, height);
        if (!cancelled && nextDimensions !== null) {
          setResolvedDimensions(nextDimensions);
        }
      },
      () => undefined,
    );

    return () => {
      cancelled = true;
    };
  }, [imageUrl, metadataDimensions, resolveMissingDimensions]);

  const dimensions = metadataDimensions ?? resolvedDimensions;
  const aspectRatio = dimensions
    ? dimensions.width / dimensions.height
    : normalizeFallbackAspectRatio(fallbackAspectRatio);
  const preserveIntrinsicWidth =
    presentation === "prose" && dimensions !== null;

  return (
    <View style={themedStyles.container}>
      <Pressable
        testID={`image-${node.blockIndex}`}
        onPress={
          onPressImage
            ? () => onPressImage(imageUrl, node.alt, node.caption)
            : undefined
        }
        style={[
          preserveIntrinsicWidth
            ? themedStyles.proseFrame
            : themedStyles.fullWidthFrame,
          preserveIntrinsicWidth ? { width: dimensions.width } : null,
        ]}
      >
        <Image
          source={{ uri: imageUrl }}
          accessibilityLabel={node.alt}
          style={[themedStyles.image, { aspectRatio }]}
        />
        {node.caption ? (
          <Text style={themedStyles.caption}>{node.caption}</Text>
        ) : null}
      </Pressable>
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  container: {
    paddingHorizontal: 20,
    paddingVertical: 14,
  },
  proseFrame: {
    alignSelf: "center",
    maxWidth: "100%",
  },
  fullWidthFrame: {
    width: "100%",
    overflow: "hidden",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.border.default,
    backgroundColor: colors.surface.raised,
  },
  image: {
    width: "100%",
    backgroundColor: colors.border.subtle,
  },
  caption: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 12,
    lineHeight: 18,
    color: colors.text.secondary,
    fontStyle: "italic",
  },
}));

export type { NativeImageBlockProps };
