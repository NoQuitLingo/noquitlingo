import { useEffect, useRef, useState } from "react";
import { Plus, X } from "lucide-react-native";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { Image } from "expo-image";
import * as ImagePicker from "expo-image-picker";
import * as Crypto from "expo-crypto";
import Constants from "expo-constants";
import { File } from "expo-file-system";
import { useRouter } from "expo-router";
import { useAuthStore } from "@lumoralingo/store";
import {
  authService,
  feedbackApi,
  feedbackImageMimeType,
  FEEDBACK_LIMITS,
  isFeedbackImageError,
} from "@lumoralingo/api";
import { refreshCapabilitiesOnRejection } from "@lumoralingo/shared/client-policy";
import { useCacheAdmission, useFeedbackCapability } from "@lumoralingo/shared";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { MobileTabScreen } from "../../navigation/MobileTabScreen";
import { HeaderBackButton } from "../../components/ui/HeaderBackButton";
import { IconButton } from "../../components/ui/IconButton";
import { ReadFailureRow } from "../../components/ui/ReadFailureRow";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { SettingsActionButton } from "./ExpoSettingsControls";
import { nativeMultipartFetch } from "../../lib/nativeMultipartFetch";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { mobileRoutes } from "../../navigation/routes";

export default function FeedbackScreen() {
  const admission = useCacheAdmission(getMobileClientCache());
  const { sessionScope } = useAuthStore();
  return (
    <FeedbackForm
      key={`${sessionScope}:${admission.epoch}`}
      scope={sessionScope}
    />
  );
}

function FeedbackForm({ scope }: { scope: string | null }) {
  const { t, formatter, direction } = useI18n();
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const router = useRouter();
  const capability = useFeedbackCapability(scope);
  const messageLabel = t("settings:feedback.message");
  const [message, setMessage] = useState("");
  const [images, setImages] = useState<{ uri: string; mimeType: string }[]>([]);
  const [pending, setPending] = useState(false);
  const [picking, setPicking] = useState(false);
  const [invalidAttachments, setInvalidAttachments] = useState(false);
  const [sent, setSent] = useState(false);
  const submission = useRef<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      request.current?.abort();
    };
  }, []);
  const edited = () => {
    submission.current = null;
    setInvalidAttachments(false);
    setSent(false);
  };
  const pick = async () => {
    const current = authService.captureRuntimeGuard();
    setPicking(true);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsMultipleSelection: true,
        selectionLimit: FEEDBACK_LIMITS.screenshots - images.length,
        exif: false,
      });
      if (
        !mounted.current ||
        !current() ||
        result.canceled ||
        !result.assets.length
      )
        return;
      if (images.length + result.assets.length > FEEDBACK_LIMITS.screenshots) {
        setInvalidAttachments(true);
        return;
      }
      const picked = [];
      for (const asset of result.assets) {
        const mimeType = feedbackImageMimeType(
          asset.mimeType,
          asset.fileName || asset.uri,
        );
        const size = asset.fileSize ?? new File(asset.uri).size;
        if (!mimeType || !(size > 0 && size <= FEEDBACK_LIMITS.imageBytes)) {
          setInvalidAttachments(true);
          return;
        }
        picked.push({ uri: asset.uri, mimeType });
      }
      edited();
      setImages((previous) => [...previous, ...picked]);
    } catch {
      if (mounted.current && current()) {
        showNativeNotice({
          message: describeMessage("settings:feedback.attachFailedNotice"),
          tone: "warning",
          dedupeKey: "feedback-photo-attachment",
        });
      }
    } finally {
      if (mounted.current) setPicking(false);
    }
  };
  const send = async () => {
    if (request.current || picking || !message.trim()) return;
    const current = authService.captureRuntimeGuard();
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setInvalidAttachments(false);
    try {
      const id = submission.current ?? Crypto.randomUUID();
      submission.current = id;
      const form = new FormData();
      form.append("message", message.trim());
      form.append(
        "context",
        JSON.stringify({
          platform: Platform.OS,
          app_version: Constants.expoConfig?.version || "",
          app_build: String(
            Platform.OS === "ios"
              ? Constants.expoConfig?.ios?.buildNumber || ""
              : Constants.expoConfig?.android?.versionCode || "",
          ),
          os_version: String(Platform.Version),
        }),
      );
      for (const [index, image] of images.entries()) {
        form.append("screenshots", {
          uri: image.uri,
          name: "screenshot-" + index,
          type: image.mimeType,
        } as unknown as Blob);
      }
      await refreshCapabilitiesOnRejection(
        feedbackApi.submit(form, id, {
          signal: controller.signal,
          fetchImplementation: nativeMultipartFetch,
        }),
      );
      if (!mounted.current || !current()) return;
      setMessage("");
      setImages([]);
      submission.current = null;
      setSent(true);
    } catch (cause) {
      if (mounted.current && current() && !controller.signal.aborted) {
        if (isFeedbackImageError(cause)) setInvalidAttachments(true);
        else {
          showNativeNotice({
            message: describeMessage("settings:feedback.mobile.sendFailed"),
            tone: "warning",
            dedupeKey: "feedback-send-failed",
          });
        }
      }
    } finally {
      if (request.current === controller) request.current = null;
      if (mounted.current) setPending(false);
    }
  };
  return (
    <MobileTabScreen testID="feedback-screen">
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: 24, paddingBottom: 48 }}
        >
          <HeaderBackButton
            accessibilityLabel={t("common:actions.back")}
            onPress={() =>
              router.canGoBack()
                ? router.back()
                : router.replace(mobileRoutes.settingsAbout() as never)
            }
          />
          <Text className="mt-4 mb-6 text-2xl font-serif font-bold text-text-primary">
            {t("settings:feedback.title")}
          </Text>
          {capability.error || capability.retrying ? (
            <ReadFailureRow
              message={t("settings:feedback.mobile.loadFailed")}
              onRetry={capability.reload}
              retryAccessibilityLabel={t("settings:feedback.mobile.reload")}
              retrying={capability.retrying}
              variant="footer"
            />
          ) : !capability.data ? (
            <ActivityIndicator color={colors.text.primary} />
          ) : !capability.data.enabled ? (
            <Text className="text-text-secondary">
              {t("settings:feedback.unavailable")}
            </Text>
          ) : sent ? (
            <Text
              accessibilityLiveRegion="polite"
              className="text-text-primary"
            >
              {t("settings:feedback.success")}
            </Text>
          ) : (
            <View>
              <View className="mb-4" style={themedStyles.messageBox}>
                <TextInput
                  accessibilityLabel={messageLabel}
                  testID="feedback-message"
                  value={message}
                  onChangeText={(value) => {
                    edited();
                    setMessage(value);
                  }}
                  editable={!pending}
                  multiline
                  maxLength={FEEDBACK_LIMITS.message}
                  placeholder={messageLabel}
                  placeholderTextColor={colors.text.muted}
                  textAlignVertical="top"
                  underlineColorAndroid="transparent"
                  style={themedStyles.messageInput}
                />
                <Text
                  className="px-3.5 pb-3 text-xs text-text-muted"
                  style={{ textAlign: direction === "rtl" ? "left" : "right" }}
                >
                  {t("settings:feedback.mobile.limits", {
                    characters: formatter.formatNumber(FEEDBACK_LIMITS.message),
                    screenshots: formatter.formatNumber(
                      FEEDBACK_LIMITS.screenshots,
                    ),
                    megabytes: formatter.formatNumber(
                      FEEDBACK_LIMITS.imageBytes / (1024 * 1024),
                    ),
                  })}
                </Text>
              </View>
              {images.length > 0 ? (
                <View className="mb-2 flex-row flex-wrap gap-3">
                  {images.map((image, index) => (
                    <View key={image.uri + index}>
                      <Image
                        source={{ uri: image.uri }}
                        contentFit="contain"
                        style={themedStyles.attachmentPreview}
                      />
                      <IconButton
                        accessibilityLabel={t("settings:feedback.remove", {
                          number: formatter.formatNumber(index + 1),
                        })}
                        icon={<X size={16} color={colors.text.primary} />}
                        disabled={pending}
                        style={themedStyles.attachmentRemove}
                        onPress={() => {
                          edited();
                          setImages((previous) =>
                            previous.filter(
                              (_, position) => position !== index,
                            ),
                          );
                        }}
                      />
                    </View>
                  ))}
                </View>
              ) : null}
              <View className="gap-4">
                <SettingsActionButton
                  label={t("settings:feedback.attach")}
                  icon={<Plus size={18} color={colors.text.primary} />}
                  disabled={
                    pending ||
                    picking ||
                    images.length >= FEEDBACK_LIMITS.screenshots
                  }
                  onPress={() => void pick()}
                  variant="ghost"
                  style={themedStyles.attachmentAction}
                />
                {invalidAttachments ? (
                  <Text
                    accessibilityRole="alert"
                    className="text-text-secondary"
                  >
                    {t("settings:feedback.imageError")}
                  </Text>
                ) : null}
                <SettingsActionButton
                  label={t("settings:feedback.send")}
                  loading={pending}
                  disabled={pending || picking || !message.trim()}
                  onPress={() => void send()}
                  variant="primary"
                />
              </View>
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </MobileTabScreen>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  messageBox: {
    borderWidth: 1,
    borderRadius: 12,
    borderColor: colors.border.input,
    backgroundColor: colors.surface.card,
  },
  messageInput: {
    minHeight: 160,
    padding: 14,
    color: colors.text.primary,
    fontSize: 16,
  },
  attachmentPreview: {
    width: 84,
    height: 104,
    borderRadius: 8,
    backgroundColor: colors.surface.raised,
  },
  attachmentRemove: {
    position: "absolute",
    top: 4,
    end: 4,
    borderRadius: 999,
  },
  attachmentAction: {
    alignSelf: "flex-start",
    maxWidth: "100%",
  },
}));
