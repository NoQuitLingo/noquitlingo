import { useMemo, useRef, useState } from "react";
import { StyleSheet, type StyleProp, type ViewStyle, View } from "react-native";
import { type ImageProps } from "expo-image";
import { CachedCoverImage } from "../../components/CachedCoverImage";
import { Headphones } from "lucide-react-native";

import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";
type PodcastArtworkImageProps = {
  uri?: string | null;
  uris?: readonly (string | null | undefined)[];
  className?: string;
  style?: ImageProps["style"];
  contentFit?: "cover" | "contain" | "fill" | "none" | "scale-down";
  fallbackIconSize?: number;
  eagerCredentialFreeFallback?: boolean;
  testID?: string;
  fallbackTestID?: string;
};

const styles = createThemedStyles(({ colors }) => ({
  frame: {
    overflow: "hidden",
  },
  fallback: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface.raised,
  },
  imageFill: {
    ...StyleSheet.absoluteFill,
    height: "100%",
    width: "100%",
  },
}));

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
  eagerCredentialFreeFallback = false,
  testID = "podcast-artwork-image",
  fallbackTestID = "podcast-artwork-fallback",
}: PodcastArtworkImageProps) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const imageUris = useMemo(
    () =>
      [uri, ...(uris ?? [])]
        .map(cleanUri)
        .filter(
          (candidate, index, all): candidate is string =>
            Boolean(candidate) && all.indexOf(candidate) === index,
        ),
    [uri, uris],
  );
  // Episode metadata can add/remove secondary candidates during resume.
  // Keep known failures for the same primary artwork so a working thumbnail
  // does not jump back to a failed large image and clear the native image.
  const primaryImageUri = imageUris[0] ?? "";
  const lastPrimaryImageUriRef = useRef<string | null>(null);
  const imageUrisGenerationRef = useRef(0);
  if (lastPrimaryImageUriRef.current !== primaryImageUri) {
    lastPrimaryImageUriRef.current = primaryImageUri;
    imageUrisGenerationRef.current += 1;
  }
  const imageUrisGeneration = imageUrisGenerationRef.current;
  const [failedUriState, setFailedUriState] = useState<{
    generation: number;
    uris: string[];
  }>({ generation: -1, uris: [] });
  const failedUris =
    failedUriState.generation === imageUrisGeneration
      ? failedUriState.uris
      : [];
  const imageUri = imageUris.find(
    (candidate) => !failedUris.includes(candidate),
  );
  const shouldRenderImage = Boolean(imageUri);

  if (!shouldRenderImage) {
    return (
      <View
        className={className}
        style={[
          themedStyles.frame,
          themedStyles.fallback,
          style as StyleProp<ViewStyle>,
        ]}
        testID={fallbackTestID}
      >
        <Headphones size={fallbackIconSize} color={colors.text.muted} />
      </View>
    );
  }

  return (
    <View
      className={className}
      style={[themedStyles.frame, style as StyleProp<ViewStyle>]}
      testID="podcast-artwork-frame"
    >
      <CachedCoverImage
        contentFit={contentFit}
        eagerCredentialFreeFallback={eagerCredentialFreeFallback}
        onError={() => {
          if (
            imageUri &&
            imageUrisGenerationRef.current === imageUrisGeneration
          ) {
            setFailedUriState((current) => {
              const currentUris =
                current.generation === imageUrisGeneration ? current.uris : [];
              if (currentUris.includes(imageUri)) {
                return current;
              }
              return {
                generation: imageUrisGeneration,
                uris: [...currentUris, imageUri],
              };
            });
          }
        }}
        source={{ uri: imageUri }}
        style={[themedStyles.imageFill, style]}
        testID={testID}
      />
    </View>
  );
}
