import React from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { Image } from "expo-image";
import { useNavigation } from "expo-router";
import {
  modalSupportedOrientations,
  useModalInsets,
} from "../../../components/ui/modalLayout";
import { focusManager } from "@tanstack/react-query";
import { useI18n } from "@noquitlingo/i18n/react";
import type { MathImageCompanion } from "@noquitlingo/shared";
import { isOriginalImageDeliveryCandidate } from "@noquitlingo/shared/client-cache";
import { useMobileCachedImage } from "../../../hooks/useMobileCachedImage";
import { useThemedStyles } from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";

interface Props {
  companion: MathImageCompanion;
  imageUrl: string;
  testID?: string;
}

/** Raster originals share the page-media lease; admitted SVG assets use the
 * ordinary authorized URI, never raster storage, a getSize probe or global fetch. */
export function NativeMathImageCompanion({
  companion,
  imageUrl,
  testID = "math-image-companion",
}: Props) {
  const { t } = useI18n();
  const themed = useThemedStyles(styles);
  const screen = useWindowDimensions();
  const insets = useModalInsets();
  const navigation = useNavigation();
  const model = useMobileCachedImage(
    imageUrl,
    undefined,
    "pages",
    !isOriginalImageDeliveryCandidate(imageUrl),
  );
  const focused = React.useSyncExternalStore(focusManager.subscribe, () =>
    focusManager.isFocused(),
  );
  const [attempt, setAttempt] = React.useState(0);
  const [displayed, setDisplayed] = React.useState<string | null>(null);
  const [preview, setPreview] = React.useState<string | null>(null);
  const [failedIdentity, setFailedIdentity] = React.useState<string | null>(
    null,
  );
  const currentIdentity = React.useRef("");
  const retireDisplay = React.useCallback(() => {
    currentIdentity.current = "";
    setPreview(null);
    setDisplayed(null);
    setAttempt((value) => value + 1);
  }, []);
  const subscribeNavigation = React.useCallback(
    (notify: () => void) => {
      const blur = navigation.addListener("blur", () => {
        // A push can blur Reading without backgrounding the application.
        // Retire even when blur/focus are batched into the same React commit.
        retireDisplay();
        notify();
      });
      const focus = navigation.addListener("focus", notify);
      return () => {
        blur();
        focus();
      };
    },
    [navigation, retireDisplay],
  );
  const navigationFocused = React.useSyncExternalStore(
    subscribeNavigation,
    () => navigation.isFocused(),
  );
  const identity = JSON.stringify([
    model.admission,
    model.displayEpoch,
    imageUrl,
  ]);
  const blocked = failedIdentity === identity;
  const uri = focused && navigationFocused && !blocked ? model.data.uri : null;
  const displayKey = JSON.stringify([identity, uri]);
  const [lifetime, setLifetime] = React.useState({
    key: displayKey,
    epoch: 0,
  });
  let displayEpoch = lifetime.epoch;
  if (lifetime.key !== displayKey) {
    // A -> withdrawn/B -> A is a new display lifetime even at the same URL.
    // Adjusting this component's own state before commit prevents old readiness,
    // preview state and native callbacks from becoming current again.
    displayEpoch += 1;
    setLifetime({ key: displayKey, epoch: displayEpoch });
    setDisplayed(null);
    setPreview(null);
  }
  const imageIdentity = JSON.stringify([displayKey, displayEpoch, attempt]);
  currentIdentity.current = imageIdentity;
  const ready = !!uri && displayed === imageIdentity;
  const unavailable =
    blocked ||
    model.data.status === "denied" ||
    model.data.status === "unavailable";
  const label = t("reading:math.sourceImage");
  React.useEffect(
    () =>
      focusManager.subscribe(() => {
        // Close even a batched background/foreground transition. The new native
        // image key also requires its own display event after foreground return.
        if (!focusManager.isFocused()) retireDisplay();
      }),
    [retireDisplay],
  );
  const fail = () => {
    if (!uri || currentIdentity.current !== imageIdentity) return;
    currentIdentity.current = "";
    setFailedIdentity(identity);
    setDisplayed(null);
    setPreview(null);
    model.actions.failed();
  };
  const viewportWidth =
    screen.width - (insets.sidePadding ? insets.left + insets.right : 0);
  const previewWidth = Math.min(
    4096,
    Math.max(viewportWidth - 32, companion.width * 2),
  );
  const previewHeight = Math.min(
    4096,
    Math.max(96, (previewWidth * companion.height) / companion.width),
  );
  return (
    <View testID={testID} style={themed.container}>
      <View style={themed.header}>
        <Text style={themed.label}>{label}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            unavailable
              ? t("reading:pageReader.tryImageAgain")
              : t("reading:actions.imagePreview")
          }
          disabled={!ready && !unavailable}
          onPress={() => {
            if (unavailable) {
              setFailedIdentity(null);
              setAttempt((value) => value + 1);
              setDisplayed(null);
              void model.actions.retry();
            } else if (ready) {
              setPreview(imageIdentity);
            }
          }}
          style={themed.action}
        >
          <Text style={themed.actionText}>{unavailable ? "↻" : "↗"}</Text>
        </Pressable>
      </View>
      <View
        accessibilityState={{ busy: !ready && !unavailable }}
        style={[
          themed.canvas,
          {
            width: companion.width,
            aspectRatio: companion.width / companion.height,
          },
        ]}
      >
        <Image
          key={imageIdentity}
          testID="math-image-content"
          source={uri ? { uri } : null}
          accessibilityLabel={companion.alt || label}
          contentFit="contain"
          cachePolicy="none"
          recyclingKey={imageIdentity}
          style={[themed.image, { opacity: ready ? 1 : 0 }]}
          onDisplay={() => {
            if (uri && currentIdentity.current === imageIdentity)
              setDisplayed(imageIdentity);
          }}
          onError={fail}
        />
        {!ready ? (
          <View style={themed.overlay}>
            {unavailable ? (
              <Text accessibilityLiveRegion="polite" style={themed.error}>
                {t("reading:math.imageUnavailable")}
              </Text>
            ) : (
              <ActivityIndicator color={themed.error.color} />
            )}
          </View>
        ) : null}
      </View>
      {uri && ready && preview === imageIdentity ? (
        <Modal
          supportedOrientations={modalSupportedOrientations}
          presentationStyle="overFullScreen"
          visible
          animationType="none"
          onRequestClose={() => setPreview(null)}
        >
          <View
            accessibilityViewIsModal
            style={[
              themed.preview,
              insets.sidePadding,
              { paddingTop: insets.top, paddingBottom: insets.bottom },
            ]}
          >
            <View style={themed.header}>
              <Text style={themed.label}>{label}</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("reading:actions.closeImagePreview")}
                onPress={() => setPreview(null)}
                style={themed.action}
              >
                <Text style={themed.actionText}>×</Text>
              </Pressable>
            </View>
            <ScrollView
              style={themed.previewScroll}
              contentContainerStyle={themed.previewVertical}
              nestedScrollEnabled
            >
              <ScrollView
                horizontal
                nestedScrollEnabled
                style={themed.previewHorizontal}
              >
                <Image
                  key={imageIdentity}
                  testID="math-image-preview"
                  source={{ uri }}
                  accessibilityLabel={companion.alt || label}
                  contentFit="contain"
                  cachePolicy="none"
                  recyclingKey={imageIdentity}
                  onError={fail}
                  style={{
                    width: previewWidth,
                    height: previewHeight,
                    backgroundColor: themed.canvas.backgroundColor,
                  }}
                />
              </ScrollView>
            </ScrollView>
          </View>
        </Modal>
      ) : null}
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  container: {
    marginVertical: 10,
    borderWidth: 1,
    borderColor: colors.border.default,
    borderRadius: 8,
    overflow: "hidden",
  },
  header: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    paddingStart: 12,
  },
  label: { flex: 1, color: colors.text.secondary, fontSize: 12 },
  action: {
    width: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  actionText: { color: colors.text.primary, fontSize: 24 },
  canvas: {
    direction: "ltr",
    alignSelf: "center",
    maxWidth: "100%",
    minHeight: 48,
    maxHeight: 360,
    backgroundColor: colors.surface.publisherCanvas,
    overflow: "hidden",
  },
  image: {
    position: "absolute",
    top: 0,
    left: 0,
    width: "100%",
    height: "100%",
  },
  overlay: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 8,
  },
  error: {
    color: colors.text.publisherInk,
    fontSize: 12,
    textAlign: "center",
  },
  preview: { flex: 1, backgroundColor: colors.surface.raised },
  previewScroll: {
    flex: 1,
    backgroundColor: colors.surface.publisherCanvas,
  },
  previewVertical: {
    flexGrow: 1,
    justifyContent: "center",
    direction: "ltr",
  },
  previewHorizontal: { direction: "ltr" },
}));
