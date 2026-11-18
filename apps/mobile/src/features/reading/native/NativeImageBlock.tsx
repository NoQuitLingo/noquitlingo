import React from "react";
import { Image, Modal, Pressable, Text, View } from "react-native";
import { Image as ExpoImage } from "expo-image";
import { focusManager } from "@tanstack/react-query";
import { useI18n } from "@lumoralingo/i18n/react";
import { isOriginalImageDeliveryCandidate } from "@lumoralingo/shared/client-cache";
import { useMobileCachedImage } from "../../../hooks/useMobileCachedImage";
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
  onReadyChange?: (ready: boolean) => void;
}

export function NativeImageBlock(props: NativeImageBlockProps) {
  return isOriginalImageDeliveryCandidate(props.imageUrl) ? (
    <NativeOriginalImageBlock key={props.imageUrl} {...props} />
  ) : (
    <NativeImageBlockContent {...props} />
  );
}

/** The inline image, dimension probe and enlarged preview share one lease.
 * Never hand an encoded URI to the route's legacy lightbox: it cannot be revoked
 * after account/access withdrawal or when the virtualized row is retired. */
function NativeOriginalImageBlock(props: NativeImageBlockProps) {
  const model = useMobileCachedImage(props.imageUrl, undefined, "pages", false);
  const { t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const focused = React.useSyncExternalStore(focusManager.subscribe, () =>
    focusManager.isFocused(),
  );
  const identity = JSON.stringify([model.admission, props.imageUrl]);
  const [previewIdentity, setPreviewIdentity] = React.useState<string | null>(
    null,
  );
  const uri = focused ? model.data.uri : null;
  React.useEffect(
    () =>
      focusManager.subscribe(() => {
        // Observe every transition, including a background/foreground batch.
        if (!focusManager.isFocused()) setPreviewIdentity(null);
      }),
    [],
  );
  React.useLayoutEffect(() => {
    if (!uri) setPreviewIdentity(null);
  }, [uri]);
  return (
    <>
      <NativeImageBlockContent
        {...props}
        imageUrl={uri ?? ""}
        managed
        onError={model.actions.failed}
        onPressImage={
          uri && props.onPressImage
            ? () => setPreviewIdentity(identity)
            : undefined
        }
      />
      {model.data.status === "denied" || model.data.status === "unavailable" ? (
        <View style={themedStyles.failure} accessibilityLiveRegion="polite">
          <Text style={themedStyles.failureText}>
            {t("reading:pageReader.imageLoadFailed")}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => void model.actions.retry()}
            style={themedStyles.retry}
          >
            <Text style={themedStyles.failureText}>
              {t("reading:pageReader.tryImageAgain")}
            </Text>
          </Pressable>
        </View>
      ) : null}
      {uri && previewIdentity === identity ? (
        <Modal
          transparent
          visible
          animationType="none"
          onRequestClose={() => setPreviewIdentity(null)}
        >
          <View accessibilityViewIsModal style={themedStyles.preview}>
            <ExpoImage
              testID="original-image-preview"
              source={{ uri }}
              accessibilityLabel={props.node.alt}
              contentFit="contain"
              cachePolicy="none"
              recyclingKey={identity}
              style={themedStyles.previewImage}
              onError={model.actions.failed}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("reading:actions.closeImagePreview")}
              onPress={() => setPreviewIdentity(null)}
              style={themedStyles.previewClose}
            >
              <Text style={themedStyles.previewText}>×</Text>
            </Pressable>
            {props.node.caption ? (
              <Text style={themedStyles.previewCaption}>
                {props.node.caption}
              </Text>
            ) : null}
          </View>
        </Modal>
      ) : null}
    </>
  );
}

function NativeImageBlockContent({
  node,
  imageUrl,
  fallbackAspectRatio,
  resolveMissingDimensions = true,
  presentation = "prose",
  onPressImage,
  onReadyChange,
  managed = false,
  onError,
}: NativeImageBlockProps & { managed?: boolean; onError?: () => void }) {
  const themedStyles = useThemedStyles(styles);
  const readyCallback = React.useRef(onReadyChange);
  const imageIdentity = React.useMemo(() => ({}), [imageUrl]);
  const currentImage = React.useRef<object | null>(null);
  React.useLayoutEffect(() => {
    readyCallback.current = onReadyChange;
  }, [onReadyChange]);
  React.useLayoutEffect(() => {
    currentImage.current = imageIdentity;
    readyCallback.current?.(false);
    return () => {
      currentImage.current = null;
      readyCallback.current?.(false);
    };
  }, [imageIdentity]);
  const reportReady = (ready: boolean) => {
    if (imageUrl && currentImage.current === imageIdentity)
      readyCallback.current?.(ready);
  };
  const handleError = () => {
    if (currentImage.current !== imageIdentity) return;
    reportReady(false);
    onError?.();
  };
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
        {managed ? (
          <ExpoImage
            key={imageUrl}
            testID={`original-image-${node.blockIndex}`}
            source={imageUrl ? { uri: imageUrl } : null}
            accessibilityLabel={node.alt}
            contentFit="contain"
            cachePolicy="none"
            onLoad={() => reportReady(true)}
            onError={handleError}
            style={[themedStyles.image, { aspectRatio }]}
          />
        ) : (
          <Image
            key={imageUrl}
            source={{ uri: imageUrl }}
            accessibilityLabel={node.alt}
            onLoad={() => reportReady(true)}
            onError={handleError}
            style={[themedStyles.image, { aspectRatio }]}
          />
        )}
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
  failure: {
    paddingHorizontal: 20,
    paddingBottom: 14,
  },
  failureText: {
    color: colors.text.secondary,
  },
  retry: {
    minHeight: 44,
    justifyContent: "center",
  },
  preview: {
    flex: 1,
    backgroundColor: colors.overlay.scrim,
  },
  previewImage: {
    flex: 1,
    width: "100%",
  },
  previewClose: {
    position: "absolute",
    top: 48,
    end: 24,
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.overlay.scrim,
  },
  previewText: {
    color: colors.text.inverse,
    fontSize: 28,
  },
  previewCaption: {
    color: colors.text.inverse,
    padding: 20,
    paddingBottom: 40,
    textAlign: "center",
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
