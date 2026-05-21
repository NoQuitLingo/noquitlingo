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
  className?: string;
  style?: ImageProps["style"];
  contentFit?: "cover" | "contain" | "fill" | "none" | "scale-down";
  fallbackIconSize?: number;
  testID?: string;
  fallbackTestID?: string;
};

const styles = StyleSheet.create({
  fallback: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colorTokens.bg.elevated,
  },
});

const cleanUri = (value?: string | null) => {
  const trimmed = value?.trim();
  return trimmed || undefined;
};

export function PodcastArtworkImage({
  uri,
  className,
  style,
  contentFit = "cover",
  fallbackIconSize = 24,
  testID = "podcast-artwork-image",
  fallbackTestID = "podcast-artwork-fallback",
}: PodcastArtworkImageProps) {
  const imageUri = cleanUri(uri);
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const shouldRenderImage = Boolean(imageUri && failedUri !== imageUri);

  if (!shouldRenderImage) {
    return (
      <View
        className={className}
        style={[styles.fallback, style as StyleProp<ViewStyle>]}
        testID={fallbackTestID}
      >
        <Headphones size={fallbackIconSize} color={colorTokens.text.muted} />
      </View>
    );
  }

  return (
    <Image
      className={className}
      contentFit={contentFit}
      onError={() => setFailedUri(imageUri ?? null)}
      source={{ uri: imageUri }}
      style={style}
      testID={testID}
    />
  );
}
