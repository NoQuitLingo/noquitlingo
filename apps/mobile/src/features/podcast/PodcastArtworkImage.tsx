import { useState } from "react";
import {
  StyleSheet,
  type StyleProp,
  type ViewStyle,
  View,
} from "react-native";
import { Image, type ImageProps } from "expo-image";
import { Headphones } from "lucide-react-native";

import { colorTokens } from "../../styles/tokens";

type PodcastArtworkImageProps = {
  uri?: string | null;
  uris?: readonly (string | null | undefined)[];
  className?: string;
  style?: ImageProps["style"];
  contentFit?: "cover" | "contain" | "fill" | "none" | "scale-down";
  fallbackIconSize?: number;
  testID?: string;
  fallbackTestID?: string;
};

const styles = StyleSheet.create({
  frame: {
    overflow: "hidden",
  },
  fallback: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colorTokens.bg.elevated,
  },
  imageFill: {
    ...StyleSheet.absoluteFillObject,
    height: "100%",
    width: "100%",
  },
});

const cleanUri = (value?: string | null) => {
  const trimmed = value?.trim();
  return trimmed || undefined;
};

export function PodcastArtworkImage({
  uri,
  uris,
  className,
  style,
  contentFit = "cover",
  fallbackIconSize = 24,
  testID = "podcast-artwork-image",
  fallbackTestID = "podcast-artwork-fallback",
}: PodcastArtworkImageProps) {
  const imageUris = [uri, ...(uris ?? [])]
    .map(cleanUri)
    .filter(
      (candidate, index, all): candidate is string =>
        Boolean(candidate) && all.indexOf(candidate) === index,
    );
  const [failedUris, setFailedUris] = useState<string[]>([]);
  const imageUri = imageUris.find((candidate) => !failedUris.includes(candidate));
  const shouldRenderImage = Boolean(imageUri);

  if (!shouldRenderImage) {
    return (
      <View
        className={className}
        style={[styles.frame, styles.fallback, style as StyleProp<ViewStyle>]}
        testID={fallbackTestID}
      >
        <Headphones size={fallbackIconSize} color={colorTokens.text.muted} />
      </View>
    );
  }

  return (
    <View
      className={className}
      style={[styles.frame, style as StyleProp<ViewStyle>]}
      testID="podcast-artwork-frame"
    >
      <Image
        contentFit={contentFit}
        onError={() => {
          if (imageUri) {
            setFailedUris((current) =>
              current.includes(imageUri) ? current : [...current, imageUri],
            );
          }
        }}
        source={{ uri: imageUri }}
        style={[styles.imageFill, style]}
        testID={testID}
      />
    </View>
  );
}
