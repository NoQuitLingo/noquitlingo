import { useEffect, useState } from "react";
import { AccessibilityInfo, StyleSheet, View } from "react-native";

import { useMobileTheme } from "../../theme/mobileThemeContext";
import { CachedCoverImage } from "../CachedCoverImage";
import { useModalFrame } from "./modalLayout";
import { useNativePresentation } from "./nativePresentation";

export interface ConfirmationSheetProps {
  title: string;
  message?: string | { before: string; emphasis: string; after: string };
  cancelLabel: string;
  confirmLabel: string;
  destructive?: boolean;
  cover?: { uri: string; headers?: Record<string, string> };
  coverFallbackUris?: readonly string[];
  squareCover?: boolean;
  busy?: boolean;
  failure?: string;
  onCancel: () => void;
  onConfirm: () => void;
  testID?: string;
}

export function useNativeConfirmation({
  cover,
  coverFallbackUris = [],
  squareCover,
  failure,
}: ConfirmationSheetProps) {
  useNativePresentation(true);
  const { width, height, fontScale } = useModalFrame();
  const { colors, colorScheme, shadows } = useMobileTheme();
  const [failedUris, setFailedUris] = useState<string[]>([]);
  useEffect(() => {
    if (failure) AccessibilityInfo.announceForAccessibility(failure);
  }, [failure]);

  // Only the artwork crosses into RN: keep the cache lease, authentication
  // headers and failure fallback of the row that opened this sheet.
  const candidates = cover?.uri ? [cover.uri, ...coverFallbackUris] : [];
  const uri = candidates.find((candidate) => !failedUris.includes(candidate));
  const failArtwork = (allowFallback: boolean) => {
    if (!uri) return;
    // A retryable error is followed by onUnavailable for the same source.
    // Withdrawal/denial reports only onUnavailable and must stop the chain.
    setFailedUris((failed) => {
      if (failed.includes(uri)) return failed;
      return allowFallback ? [...failed, uri] : candidates;
    });
  };
  const artwork = uri ? (
    <View
      accessible={false}
      style={[
        shadows.card,
        squareCover ? { width: 94, height: 94 } : { width: 76, height: 114 },
      ]}
    >
      <CachedCoverImage
        key={uri}
        accessible={false}
        source={uri === cover?.uri ? cover : { uri }}
        contentFit="cover"
        transition={0}
        recyclingKey={uri}
        onError={() => failArtwork(true)}
        onUnavailable={() => failArtwork(false)}
        style={{
          ...StyleSheet.absoluteFill,
          backgroundColor: colors.surface.subtle,
          borderRadius: squareCover ? 16 : 7,
          borderColor: colors.border.default,
          borderWidth: StyleSheet.hairlineWidth,
        }}
      />
    </View>
  ) : null;
  return {
    width,
    height,
    colors,
    colorScheme,
    artwork,
    stack: width < 350 || fontScale > 1.35,
  };
}
