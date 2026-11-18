import { useEffect, useRef, useState } from "react";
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
import { authService, feedbackApi, FEEDBACK_LIMITS } from "@lumoralingo/api";
import { useCacheAdmission, useFeedbackCapability } from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import { MobileTabScreen } from "../../navigation/MobileTabScreen";
import { HeaderBackButton } from "../../components/ui/HeaderBackButton";
import { SettingsActionButton } from "./ExpoSettingsControls";
import { nativeMultipartFetch } from "../../lib/nativeMultipartFetch";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { mobileRoutes } from "../../navigation/routes";

export function FeedbackSettingsEntry() {
  const { sessionScope } = useAuthStore();
  const { data } = useFeedbackCapability(sessionScope);
  const { t } = useI18n();
  const router = useRouter();
  if (!data?.enabled) return null;
  return (
    <View className="mb-6">
      <SettingsActionButton
        label={t("settings:feedback.entry")}
        onPress={() => router.push("/settings/feedback" as never)}
        variant="ghost"
      />
    </View>
  );
}

export default function FeedbackScreen() {
  const admission = useCacheAdmission(getMobileClientCache());
  const { sessionScope } = useAuthStore();
  return <FeedbackForm key={admission.epoch} scope={sessionScope} />;
}

function FeedbackForm({ scope }: { scope: string | null }) {
  const { t, formatter } = useI18n();
  const { colors } = useMobileTheme();
  const router = useRouter();
  const capability = useFeedbackCapability(scope);
  const [message, setMessage] = useState("");
  const [images, setImages] = useState<ImagePicker.ImagePickerAsset[]>([]);
  const [pending, setPending] = useState(false);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<"send" | "image" | "permission" | null>(
    null,
  );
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
    setError(null);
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
      const picked = result.assets.map((asset) => {
        // Some photo providers omit MIME metadata. Infer only an allowlisted
        // extension; the backend still decodes and verifies the actual bytes.
        const extension = (asset.fileName || asset.uri)
          .match(/\.(png|jpe?g|webp)(?:[?#]|$)/i)?.[1]
          ?.toLowerCase();
        const inferred = extension
          ? `image/${extension === "jpg" ? "jpeg" : extension}`
          : "";
        return {
          ...asset,
          mimeType: asset.mimeType?.toLowerCase() || inferred,
        };
      });
      const valid = picked.every((asset) => {
        const size = asset.fileSize ?? new File(asset.uri).size;
        return (
          size > 0 &&
          size <= FEEDBACK_LIMITS.imageBytes &&
          ["image/png", "image/jpeg", "image/webp"].includes(
            asset.mimeType || "",
          )
        );
      });
      if (
        !valid ||
        images.length + picked.length > FEEDBACK_LIMITS.screenshots
      ) {
        setError("image");
        return;
      }
      edited();
      setImages((previous) => [...previous, ...picked]);
    } catch {
      if (mounted.current && current()) setError("permission");
    } finally {
      if (mounted.current) setPicking(false);
    }
  };
  const send = async () => {
    if (pending || picking || !message.trim()) return;
    const current = authService.captureRuntimeGuard();
    const controller = new AbortController();
    request.current = controller;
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
    setPending(true);
    setError(null);
    try {
      await feedbackApi.submit(form, id, {
        signal: controller.signal,
        fetchImplementation: nativeMultipartFetch,
      });
      if (!mounted.current || !current()) return;
      setMessage("");
      setImages([]);
      submission.current = null;
      setSent(true);
    } catch {
      if (mounted.current && current() && !controller.signal.aborted)
        setError("send");
    } finally {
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
                : router.replace(mobileRoutes.tabSettings() as never)
            }
          />
          <Text className="mt-4 mb-6 text-2xl font-serif font-bold text-text-primary">
            {t("settings:feedback.title")}
          </Text>
          {capability.error ? (
            <View>
              <Text
                accessibilityRole="alert"
                className="text-text-secondary mb-4"
              >
                {t("settings:feedback.error")}
              </Text>
              <SettingsActionButton
                label={t("common:actions.retry")}
                onPress={capability.reload}
              />
            </View>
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
              <Text className="text-text-primary mb-2">
                {t("settings:feedback.message")}
              </Text>
              <TextInput
                accessibilityLabel={t("settings:feedback.message")}
                testID="feedback-message"
                value={message}
                onChangeText={(value) => {
                  edited();
                  setMessage(value);
                }}
                editable={!pending}
                multiline
                maxLength={FEEDBACK_LIMITS.message}
                placeholder={t("settings:feedback.placeholder")}
                placeholderTextColor={colors.text.muted}
                textAlignVertical="top"
                style={{
                  minHeight: 160,
                  padding: 14,
                  borderWidth: 1,
                  borderRadius: 12,
                  borderColor: colors.border.input,
                  backgroundColor: colors.surface.card,
                  color: colors.text.primary,
                  fontSize: 16,
                }}
              />
              <Text className="text-text-muted text-xs mt-2 mb-4">
                {t("settings:feedback.limits")}
              </Text>
              {images.map((image, index) => (
                <View
                  key={image.uri + index}
                  className="flex-row items-center gap-3 mb-3"
                >
                  <Image
                    source={{ uri: image.uri }}
                    contentFit="contain"
                    style={{ width: 72, height: 96 }}
                  />
                  <SettingsActionButton
                    label={t("settings:feedback.remove", {
                      number: formatter.formatNumber(index + 1),
                    })}
                    disabled={pending}
                    variant="ghost"
                    onPress={() => {
                      edited();
                      setImages(
                        images.filter((_, position) => position !== index),
                      );
                    }}
                  />
                </View>
              ))}
              <SettingsActionButton
                label={t("settings:feedback.attach")}
                disabled={
                  pending ||
                  picking ||
                  images.length >= FEEDBACK_LIMITS.screenshots
                }
                onPress={() => void pick()}
                variant="secondary"
              />
              <Text className="text-text-muted text-xs leading-5 my-5">
                {t("settings:feedback.privacy")}
              </Text>
              {error ? (
                <Text
                  accessibilityRole="alert"
                  className="text-text-secondary mb-4"
                >
                  {t(
                    error === "image"
                      ? "settings:feedback.imageError"
                      : error === "permission"
                        ? "settings:feedback.permission"
                        : "settings:feedback.error",
                  )}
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
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </MobileTabScreen>
  );
}
