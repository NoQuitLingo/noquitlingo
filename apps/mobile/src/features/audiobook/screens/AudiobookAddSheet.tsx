import { playMobileHaptic } from "../../../lib/mobileHaptics";
import { useEffect, useRef, useState, type ComponentType } from "react";
import {
  ActivityIndicator,
  Keyboard,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { CachedCoverImage as Image } from "../../../components/CachedCoverImage";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  BookOpen,
  Eye,
  FileUp,
  Rss,
  X,
  type LucideProps,
} from "lucide-react-native";
import {
  authService,
  audiobookApi,
  type AudiobookFeedPreview,
} from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";

import { AudiobookAddSheetFrame } from "./AudiobookAddSheetFrame";
import { StyledPressable } from "../../../components/ui/StyledPressable";
import {
  BackChevronIcon,
  ForwardChevronIcon,
} from "../../../components/ui/DirectionalIcons";
import { resolveAssetUrl } from "../../../utils/navHelpers";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";
import { reportMobileActionFailure } from "../../../utils/mobileActionFailure";

type AudiobookAddSheetProps = {
  visible: boolean;
  onAddFile?: () => void | Promise<void>;
  onClose: () => void;
  onSubscribed: () => void;
};

type AddMethodProps = {
  description: string;
  icon: ComponentType<LucideProps>;
  onPress: () => void;
  separated?: boolean;
  title: string;
};

function AddMethod({
  description,
  icon: Icon,
  onPress,
  separated = false,
  title,
}: AddMethodProps) {
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(addSheetStyles);
  return (
    <StyledPressable
      accessibilityLabel={title}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [
        styles.method,
        separated ? styles.methodSeparated : null,
        pressed ? styles.pressed : null,
      ]}
    >
      <View style={styles.methodIcon}>
        <Icon color={colors.text.primary} size={21} />
      </View>
      <View style={styles.methodCopy}>
        <Text style={styles.methodTitle}>{title}</Text>
        <Text style={styles.methodDescription}>{description}</Text>
      </View>
      <ForwardChevronIcon color={colors.text.muted} size={18} />
    </StyledPressable>
  );
}

export function AudiobookAddSheet({
  visible,
  onAddFile,
  onClose,
  onSubscribed,
}: AudiobookAddSheetProps) {
  const { formatter, t } = useI18n();
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(addSheetStyles);
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const bottomPadding = Math.max(insets.bottom, 20);
  // Bound the chooser, not its text: methods scroll while Cancel stays reachable.
  const chooserHeight = Math.min(
    (onAddFile ? 340 : 244) + bottomPadding,
    windowHeight * 0.65,
  );
  const [step, setStep] = useState<"methods" | "rss">("methods");
  const [feedUrl, setFeedUrl] = useState("");
  const [preview, setPreview] = useState<AudiobookFeedPreview | null>(null);
  const [operation, setOperation] = useState<"preview" | "subscribe" | null>(
    null,
  );
  const [failure, setFailure] = useState<"preview" | "subscribe" | null>(null);
  const pendingFilePickerRef = useRef<{
    open: () => void | Promise<void>;
    isCurrent: () => boolean;
  } | null>(null);

  useEffect(
    () => () => {
      pendingFilePickerRef.current = null;
    },
    [],
  );

  useEffect(() => {
    if (visible) {
      pendingFilePickerRef.current = null;
      return;
    }
    setStep("methods");
    setFeedUrl("");
    setPreview(null);
    setFailure(null);
    setOperation(null);
  }, [visible]);

  const close = () => {
    if (operation) return;
    pendingFilePickerRef.current = null;
    Keyboard.dismiss();
    onClose();
  };

  const loadPreview = async () => {
    const candidate = feedUrl.trim();
    if (!candidate || operation) return;
    Keyboard.dismiss();
    setOperation("preview");
    setFailure(null);
    try {
      setPreview(await audiobookApi.previewFeed(candidate));
    } catch (error) {
      setPreview(null);
      setFailure("preview");
      reportMobileActionFailure(error, {
        operation: "audiobook.feed.preview",
      });
    } finally {
      setOperation(null);
    }
  };

  const subscribe = async () => {
    if (!preview || operation) return;
    Keyboard.dismiss();
    setOperation("subscribe");
    setFailure(null);
    const current = authService.captureRuntimeGuard();
    try {
      await audiobookApi.subscribeFeed(feedUrl.trim(), preview);
      playMobileHaptic("selection", current);
      onClose();
      onSubscribed();
    } catch (error) {
      playMobileHaptic("error", current);
      setFailure("subscribe");
      reportMobileActionFailure(error, {
        operation: "audiobook.feed.subscribe",
      });
    } finally {
      setOperation(null);
    }
  };

  const openFilePicker = () => {
    if (!onAddFile || operation || pendingFilePickerRef.current) return;
    Keyboard.dismiss();
    if (Platform.OS === "ios") {
      // UIKit cannot present the picker while this native modal is dismissing.
      pendingFilePickerRef.current = {
        open: onAddFile,
        isCurrent: authService.captureRuntimeGuard(),
      };
      onClose();
      return;
    }
    onClose();
    void onAddFile();
  };

  const completeModalDismissal = () => {
    const pending = pendingFilePickerRef.current;
    pendingFilePickerRef.current = null;
    if (pending?.isCurrent()) void pending.open();
  };

  const title = t(
    step === "methods"
      ? "content:audiobook.addAudiobook"
      : "content:audiobook.rss.heading",
  );

  return (
    <AudiobookAddSheetFrame
      visible={visible}
      onDismiss={close}
      onClosed={completeModalDismissal}
      dismissible={!operation}
      height={
        step === "methods"
          ? chooserHeight
          : preview
            ? Math.min(640 + bottomPadding, windowHeight * 0.8)
            : 320 + bottomPadding
      }
    >
      <View style={styles.fill}>
        <View
          style={[
            styles.header,
            step === "methods" ? styles.chooserHeader : null,
          ]}
        >
          {step === "rss" ? (
            <StyledPressable
              accessibilityLabel={t("common:actions.back")}
              accessibilityRole="button"
              disabled={Boolean(operation)}
              onPress={() => {
                Keyboard.dismiss();
                setFailure(null);
                setStep("methods");
              }}
              style={({ pressed }) => [
                styles.headerButton,
                pressed ? styles.pressed : null,
              ]}
            >
              <BackChevronIcon color={colors.text.primary} size={21} />
            </StyledPressable>
          ) : null}
          <View style={styles.headerCopy}>
            <Text
              accessibilityRole="header"
              numberOfLines={2}
              style={styles.title}
            >
              {title}
            </Text>
            {step === "rss" ? (
              <Text numberOfLines={2} style={styles.description}>
                {t("content:audiobook.rss.description")}
              </Text>
            ) : null}
          </View>
          {step === "rss" ? (
            <StyledPressable
              accessibilityLabel={t("common:actions.close")}
              accessibilityRole="button"
              disabled={Boolean(operation)}
              onPress={close}
              style={({ pressed }) => [
                styles.headerButton,
                pressed ? styles.pressed : null,
              ]}
            >
              <X color={colors.text.primary} size={21} />
            </StyledPressable>
          ) : null}
        </View>

        {step === "methods" ? (
          <>
            <ScrollView style={styles.methods} testID="audiobook-add-methods">
              <AddMethod
                icon={Rss}
                title={t("content:audiobook.rss.subscribe")}
                description={t("content:audiobook.rss.description")}
                onPress={() => setStep("rss")}
              />
              {onAddFile ? (
                <AddMethod
                  separated
                  icon={FileUp}
                  title={t("content:audiobook.addFile")}
                  description={t("sources:uploads.selection.audiobookFormats")}
                  onPress={openFilePicker}
                />
              ) : null}
            </ScrollView>
            <View
              style={[styles.chooserFooter, { paddingBottom: bottomPadding }]}
            >
              <StyledPressable
                accessibilityRole="button"
                onPress={close}
                style={({ pressed }) => [
                  styles.cancelButton,
                  pressed ? styles.cancelPressed : null,
                ]}
              >
                <Text style={styles.cancelText}>
                  {t("common:actions.cancel")}
                </Text>
              </StyledPressable>
            </View>
          </>
        ) : (
          <ScrollView
            style={styles.rssScroll}
            testID="audiobook-rss-scroll"
            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={[
              styles.rssContent,
              { paddingBottom: Math.max(insets.bottom, 24) },
            ]}
          >
            <Text style={styles.label}>
              {t("content:audiobook.rss.urlLabel")}
            </Text>
            <TextInput
              accessibilityLabel={t("content:audiobook.rss.urlLabel")}
              autoCapitalize="none"
              autoCorrect={false}
              editable={!operation}
              keyboardType="url"
              returnKeyType="go"
              placeholder={t("content:audiobook.rss.urlPlaceholder")}
              placeholderTextColor={colors.text.muted}
              value={feedUrl}
              onChangeText={(value) => {
                setFeedUrl(value);
                setPreview(null);
                setFailure(null);
              }}
              onSubmitEditing={() => void loadPreview()}
              style={styles.input}
            />
            <StyledPressable
              accessibilityRole="button"
              disabled={!feedUrl.trim() || Boolean(operation)}
              onPress={() => void loadPreview()}
              style={({ pressed }) => [
                styles.primaryButton,
                !feedUrl.trim() || operation ? styles.disabled : null,
                pressed ? styles.primaryPressed : null,
              ]}
            >
              {operation === "preview" ? (
                <ActivityIndicator color={colors.action.primaryFg} />
              ) : (
                <Eye color={colors.action.primaryFg} size={18} />
              )}
              <Text style={styles.primaryButtonText}>
                {t("content:audiobook.rss.preview")}
              </Text>
            </StyledPressable>

            {failure ? (
              <Text accessibilityRole="alert" style={styles.failure}>
                {t(
                  failure === "preview"
                    ? "content:audiobook.rss.previewFailed"
                    : "content:audiobook.rss.subscribeFailed",
                )}
              </Text>
            ) : null}

            {preview ? (
              <View style={styles.previewSection}>
                <View style={styles.previewHero}>
                  {preview.cover_url ? (
                    <Image
                      accessibilityIgnoresInvertColors
                      contentFit="cover"
                      source={{ uri: resolveAssetUrl(preview.cover_url) }}
                      style={styles.cover}
                    />
                  ) : (
                    <View style={styles.coverFallback}>
                      <BookOpen color={colors.text.muted} size={28} />
                    </View>
                  )}
                  <View style={styles.previewCopy}>
                    <Text style={styles.previewEyebrow}>
                      {t("content:audiobook.rss.label")}
                    </Text>
                    <Text numberOfLines={3} style={styles.previewTitle}>
                      {preview.title}
                    </Text>
                    {preview.author ? (
                      <Text numberOfLines={1} style={styles.previewAuthor}>
                        {preview.author}
                      </Text>
                    ) : null}
                    <Text style={styles.chapterCount}>
                      {t("content:audiobook.rss.chapterCount", {
                        count: preview.chapter_count,
                        formattedCount: formatter.formatNumber(
                          preview.chapter_count,
                        ),
                      })}
                    </Text>
                  </View>
                </View>

                <View style={styles.chapterSection}>
                  <Text style={styles.sectionLabel}>
                    {t("content:audiobook.chapters")}
                  </Text>
                  {preview.chapters.slice(0, 12).map((chapter, index) => (
                    <View
                      key={chapter.preview_id}
                      style={[
                        styles.chapterRow,
                        index > 0 ? styles.chapterRowSeparated : null,
                      ]}
                    >
                      <Text style={styles.chapterNumber}>
                        {formatter.formatNumber(chapter.display_order + 1)}
                      </Text>
                      <Text numberOfLines={1} style={styles.chapterTitle}>
                        {chapter.title}
                      </Text>
                    </View>
                  ))}
                </View>

                <Text style={styles.scopeCopy}>
                  {t("content:audiobook.rss.noAutomaticDownload")}
                </Text>
                <StyledPressable
                  accessibilityRole="button"
                  disabled={Boolean(operation)}
                  onPress={() => void subscribe()}
                  style={({ pressed }) => [
                    styles.primaryButton,
                    operation ? styles.disabled : null,
                    pressed ? styles.primaryPressed : null,
                  ]}
                >
                  {operation === "subscribe" ? (
                    <ActivityIndicator color={colors.action.primaryFg} />
                  ) : (
                    <Rss color={colors.action.primaryFg} size={18} />
                  )}
                  <Text style={styles.primaryButtonText}>
                    {t("content:audiobook.rss.confirmSubscribe")}
                  </Text>
                </StyledPressable>
              </View>
            ) : null}
          </ScrollView>
        )}
      </View>
    </AudiobookAddSheetFrame>
  );
}

const addSheetStyles = createThemedStyles(({ colors }) => ({
  cancelButton: {
    alignItems: "center",
    backgroundColor: colors.surface.raised,
    borderColor: colors.border.default,
    borderRadius: 12,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  cancelPressed: { backgroundColor: colors.surface.raisedHover },
  cancelText: {
    color: colors.text.primary,
    fontSize: 14,
    fontWeight: "500",
  },
  chooserFooter: {
    paddingHorizontal: 20,
    paddingTop: 12,
  },
  chooserHeader: {
    borderBottomWidth: 0,
    minHeight: 56,
    paddingHorizontal: 20,
  },
  chapterCount: {
    color: colors.text.muted,
    fontSize: 12,
    fontWeight: "600",
    marginTop: 10,
  },
  chapterNumber: {
    color: colors.text.muted,
    fontSize: 11,
    textAlign: "right",
    width: 24,
  },
  chapterRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
    minHeight: 42,
    paddingHorizontal: 4,
  },
  chapterRowSeparated: {
    borderTopColor: colors.border.subtle,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  chapterSection: {
    borderBottomColor: colors.border.subtle,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border.subtle,
    borderTopWidth: StyleSheet.hairlineWidth,
    marginTop: 20,
    paddingVertical: 14,
  },
  chapterTitle: {
    color: colors.text.secondary,
    flex: 1,
    fontSize: 13,
    minWidth: 0,
  },
  cover: {
    aspectRatio: 2 / 3,
    backgroundColor: colors.surface.subtle,
    borderColor: colors.border.default,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    width: 82,
  },
  coverFallback: {
    alignItems: "center",
    aspectRatio: 2 / 3,
    backgroundColor: colors.surface.subtle,
    borderColor: colors.border.default,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    justifyContent: "center",
    width: 82,
  },
  description: {
    color: colors.text.secondary,
    fontSize: 12,
    lineHeight: 17,
    marginTop: 3,
  },
  disabled: { opacity: 0.45 },
  failure: {
    borderLeftColor: colors.status.errorFg,
    borderLeftWidth: 2,
    color: colors.status.errorFg,
    fontSize: 13,
    lineHeight: 19,
    marginTop: 16,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  fill: { flex: 1 },
  header: {
    alignItems: "center",
    borderBottomColor: colors.border.subtle,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    gap: 10,
    minHeight: 78,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  headerButton: {
    alignItems: "center",
    backgroundColor: colors.surface.subtle,
    borderRadius: 12,
    height: 44,
    justifyContent: "center",
    width: 44,
  },
  headerCopy: { flex: 1, minWidth: 0 },
  input: {
    backgroundColor: colors.surface.subtle,
    borderColor: colors.border.default,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    color: colors.text.primary,
    fontSize: 14,
    minHeight: 50,
    marginTop: 8,
    paddingHorizontal: 14,
  },
  label: {
    color: colors.text.muted,
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.8,
    textTransform: "uppercase",
  },
  method: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
    minHeight: 96,
    paddingHorizontal: 20,
    paddingVertical: 14,
  },
  methodCopy: { flex: 1, minWidth: 0 },
  methodDescription: {
    color: colors.text.secondary,
    fontSize: 12,
    lineHeight: 17,
    marginTop: 4,
  },
  methodIcon: {
    alignItems: "center",
    backgroundColor: colors.surface.subtle,
    borderRadius: 12,
    height: 40,
    justifyContent: "center",
    width: 40,
  },
  methodSeparated: {
    borderTopColor: colors.border.subtle,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  methods: { flex: 1, minHeight: 0 },
  methodTitle: {
    color: colors.text.primary,
    fontSize: 15,
    fontWeight: "600",
  },
  pressed: { backgroundColor: colors.surface.cardHover },
  previewAuthor: {
    color: colors.text.secondary,
    fontSize: 13,
    marginTop: 5,
  },
  previewCopy: { flex: 1, minWidth: 0, paddingTop: 2 },
  previewEyebrow: {
    color: colors.text.muted,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.8,
    textTransform: "uppercase",
  },
  previewHero: { flexDirection: "row", gap: 16 },
  previewSection: {
    borderTopColor: colors.border.strong,
    borderTopWidth: StyleSheet.hairlineWidth,
    marginTop: 24,
    paddingTop: 20,
  },
  previewTitle: {
    color: colors.text.primary,
    fontSize: 19,
    fontWeight: "700",
    lineHeight: 25,
    marginTop: 7,
  },
  primaryButton: {
    alignItems: "center",
    backgroundColor: colors.action.primaryBg,
    borderRadius: 12,
    flexDirection: "row",
    gap: 8,
    justifyContent: "center",
    marginTop: 12,
    minHeight: 48,
    paddingHorizontal: 16,
  },
  primaryButtonText: {
    color: colors.action.primaryFg,
    fontSize: 14,
    fontWeight: "700",
  },
  primaryPressed: { backgroundColor: colors.action.primaryBgPressed },
  rssScroll: { flex: 1, minHeight: 0 },
  rssContent: { paddingHorizontal: 20, paddingTop: 22 },
  scopeCopy: {
    color: colors.text.muted,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 16,
  },
  sectionLabel: {
    color: colors.text.muted,
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.8,
    marginBottom: 6,
    textTransform: "uppercase",
  },
  title: {
    color: colors.text.primary,
    fontSize: 18,
    fontWeight: "700",
    lineHeight: 23,
  },
}));
