import { useMemo, useRef, useState } from "react";
import { StyleSheet, type StyleProp, type ViewStyle, View } from "react-native";
import { type ImageProps } from "expo-image";
import { CachedCoverImage } from "../../components/CachedCoverImage";
import { StaticBookCoverArtworkSkeleton } from "../../components/library/BookCoverArtworkSkeleton";
import { Headphones } from "lucide-react-native";

import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";
type PodcastArtworkImageProps = {
  uri?: string | null;
  cacheOnly?: boolean;
  uris?: readonly (string | null | undefined)[];
  className?: string;
  style?: ImageProps["style"];
  contentFit?: "cover" | "contain" | "fill" | "none" | "scale-down";
  fallbackIconSize?: number;
  revealOnDisplay?: boolean;
  onDisplay?: () => void;
  onSourceDisplay?: (uri: string) => void;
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
  placeholder: {
    ...StyleSheet.absoluteFill,
    opacity: 1,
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
  ...props
}: PodcastArtworkImageProps) {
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

  // Keep successful secondary artwork on metadata updates, but reset failures
  // and reveal readiness before a recycled card displays a different cover.
  return (
    <PodcastArtworkImageContent
      key={imageUris[0] ?? ""}
      imageUris={imageUris}
      {...props}
    />
  );
}

function PodcastArtworkImageContent({
  imageUris,
  cacheOnly,
  className,
  style,
  contentFit = "cover",
  fallbackIconSize = 24,
  revealOnDisplay = false,
  onDisplay,
  onSourceDisplay,
  testID = "podcast-artwork-image",
  fallbackTestID = "podcast-artwork-fallback",
}: Omit<PodcastArtworkImageProps, "uri" | "uris"> & {
  imageUris: string[];
}) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const [failedUris, setFailedUris] = useState<string[]>([]);
  const [displayState, setDisplayState] = useState<
    "loading" | "displayed" | "unavailable"
  >("loading");
  const imageUri = imageUris.find(
    (candidate) => !failedUris.includes(candidate),
  );
  const currentImageUriRef = useRef(imageUri);
  currentImageUriRef.current = imageUri;
  const showFallback = !imageUri || displayState === "unavailable";

  return (
    <View
      className={className}
      style={[
        themedStyles.frame,
        showFallback && themedStyles.fallback,
        style as StyleProp<ViewStyle>,
      ]}
      testID={showFallback ? fallbackTestID : "podcast-artwork-frame"}
    >
      {showFallback ? (
        <Headphones size={fallbackIconSize} color={colors.text.muted} />
      ) : null}
      {/* A static loading indicator keeps frequent cached-cover reveals from
          competing with image work. It stays below the native bitmap. */}
      {revealOnDisplay && imageUri && displayState === "loading" ? (
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          pointerEvents="none"
          style={themedStyles.placeholder}
          testID="podcast-artwork-placeholder"
        >
          <StaticBookCoverArtworkSkeleton />
        </View>
      ) : null}
      {imageUri ? (
        <CachedCoverImage
          cacheOnly={cacheOnly}
          contentFit={contentFit}
          onDisplay={
            revealOnDisplay || onDisplay || onSourceDisplay
              ? () => {
                  if (currentImageUriRef.current !== imageUri) return;
                  if (revealOnDisplay) setDisplayState("displayed");
                  onDisplay?.();
                  onSourceDisplay?.(imageUri);
                }
              : undefined
          }
          onSettled={
            revealOnDisplay
              ? () => {
                  if (currentImageUriRef.current === imageUri) {
                    setDisplayState((current) =>
                      current === "loading" ? "unavailable" : current,
                    );
                  }
                }
              : undefined
          }
          onError={() => {
            if (currentImageUriRef.current !== imageUri) return;
            // An unmanaged failure can try the next candidate. Its subsequent
            // settled callback must not reveal the still-pending replacement.
            currentImageUriRef.current = undefined;
            setFailedUris((current) =>
              current.includes(imageUri) ? current : [...current, imageUri],
            );
          }}
          source={{ uri: imageUri }}
          style={[themedStyles.imageFill, style]}
          testID={testID}
          transition={revealOnDisplay ? 0 : undefined}
        />
      ) : null}
    </View>
  );
}
