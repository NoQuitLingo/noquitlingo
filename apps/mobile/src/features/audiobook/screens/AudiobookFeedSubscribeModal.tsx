import { useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { BookOpen, Eye, Rss, X } from "lucide-react-native";
import { audiobookApi, type AudiobookFeedPreview } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";

import { resolveAssetUrl } from "../../../utils/navHelpers";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";
import { reportMobileActionFailure } from "../../../utils/mobileActionFailure";
import { StyledPressable } from "../../../components/ui/StyledPressable";

type Props = {
  visible: boolean;
  onClose: () => void;
  onSubscribed: (bookId: string) => void;
};

export function AudiobookFeedSubscribeModal({
  visible,
  onClose,
  onSubscribed,
}: Props) {
  const { formatter, t } = useI18n();
  const { colors, surfaces } = useMobileTheme();
  const styles = useThemedStyles(feedStyles);
  const [feedUrl, setFeedUrl] = useState("");
  const [preview, setPreview] = useState<AudiobookFeedPreview | null>(null);
  const [operation, setOperation] = useState<"preview" | "subscribe" | null>(
    null,
  );
  const [failed, setFailed] = useState(false);

  const close = () => {
    if (operation) return;
    setFailed(false);
    onClose();
  };

  const loadPreview = async () => {
    const candidate = feedUrl.trim();
    if (!candidate || operation) return;
    setOperation("preview");
    setFailed(false);
    try {
      setPreview(await audiobookApi.previewFeed(candidate));
    } catch (error) {
      setPreview(null);
      setFailed(true);
      reportMobileActionFailure(error, {
        operation: "audiobook.feed.preview",
      });
    } finally {
      setOperation(null);
    }
  };

  const subscribe = async () => {
    if (!preview || operation) return;
    setOperation("subscribe");
    setFailed(false);
    try {
      const result = await audiobookApi.subscribeFeed(feedUrl.trim(), preview);
      setPreview(null);
      setFeedUrl("");
      onSubscribed(result.book.id);
    } catch (error) {
      setFailed(true);
      reportMobileActionFailure(error, {
        operation: "audiobook.feed.subscribe",
      });
    } finally {
      setOperation(null);
    }
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={close}
    >
      <SafeAreaView
        accessibilityViewIsModal
        style={[styles.page, surfaces.page]}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          style={styles.fill}
        >
          <View style={styles.header}>
            <View style={styles.headerCopy}>
              <Text style={styles.heading}>
                {t("content:audiobook.rss.heading")}
              </Text>
              <Text style={styles.description}>
                {t("content:audiobook.rss.description")}
              </Text>
            </View>
            <Pressable
              accessibilityLabel={t("common:actions.close")}
              accessibilityRole="button"
              disabled={Boolean(operation)}
              onPress={close}
              style={styles.closeButton}
            >
              <X size={20} color={colors.text.primary} />
            </Pressable>
          </View>

          <View style={styles.form}>
            <Text style={styles.label}>
              {t("content:audiobook.rss.urlLabel")}
            </Text>
            <TextInput
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              placeholder={t("content:audiobook.rss.urlPlaceholder")}
              placeholderTextColor={colors.text.muted}
              value={feedUrl}
              onChangeText={(value) => {
                setFeedUrl(value);
                setPreview(null);
                setFailed(false);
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
                (!feedUrl.trim() || operation) && styles.disabled,
                pressed && styles.pressed,
              ]}
            >
              {operation === "preview" ? (
                <ActivityIndicator color={colors.action.primaryFg} />
              ) : (
                <Eye size={17} color={colors.action.primaryFg} />
              )}
              <Text style={styles.primaryButtonText}>
                {t("content:audiobook.rss.preview")}
              </Text>
            </StyledPressable>
          </View>

          {failed ? (
            <Text accessibilityRole="alert" style={styles.failure}>
              {t("content:audiobook.rss.previewFailed")}
            </Text>
          ) : null}

          {preview ? (
            <View style={styles.previewCard}>
              <View style={styles.bookRow}>
                {preview.cover_url ? (
                  <Image
                    accessibilityIgnoresInvertColors
                    source={{ uri: resolveAssetUrl(preview.cover_url) }}
                    style={styles.cover}
                  />
                ) : (
                  <View style={styles.coverFallback}>
                    <BookOpen size={28} color={colors.action.primaryBg} />
                  </View>
                )}
                <View style={styles.bookCopy}>
                  <Text numberOfLines={2} style={styles.bookTitle}>
                    {preview.title}
                  </Text>
                  {preview.author ? (
                    <Text numberOfLines={1} style={styles.author}>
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
              <FlatList
                data={preview.chapters.slice(0, 24)}
                keyExtractor={(chapter) => chapter.preview_id}
                style={styles.chapterList}
                renderItem={({ item }) => (
                  <Text numberOfLines={1} style={styles.chapter}>
                    {formatter.formatNumber(item.display_order + 1)}.{" "}
                    {item.title}
                  </Text>
                )}
              />
              <Text style={styles.scopeCopy}>
                {t("content:audiobook.rss.noAutomaticDownload")}
              </Text>
              <StyledPressable
                accessibilityRole="button"
                disabled={Boolean(operation)}
                onPress={() => void subscribe()}
                style={({ pressed }) => [
                  styles.primaryButton,
                  operation && styles.disabled,
                  pressed && styles.pressed,
                ]}
              >
                {operation === "subscribe" ? (
                  <ActivityIndicator color={colors.action.primaryFg} />
                ) : (
                  <Rss size={17} color={colors.action.primaryFg} />
                )}
                <Text style={styles.primaryButtonText}>
                  {t("content:audiobook.rss.confirmSubscribe")}
                </Text>
              </StyledPressable>
            </View>
          ) : null}
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

const feedStyles = createThemedStyles(({ colors }) => ({
  author: {
    color: colors.text.secondary,
    fontSize: 13,
    marginTop: 4,
  },
  bookCopy: { flex: 1, minWidth: 0 },
  bookRow: { flexDirection: "row", gap: 14 },
  bookTitle: { color: colors.text.primary, fontSize: 18, fontWeight: "700" },
  chapter: { color: colors.text.secondary, fontSize: 13, paddingVertical: 4 },
  chapterCount: { color: colors.text.muted, fontSize: 12, marginTop: 8 },
  chapterList: {
    backgroundColor: colors.surface.raised,
    borderRadius: 12,
    marginTop: 16,
    maxHeight: 190,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  closeButton: {
    alignItems: "center",
    backgroundColor: colors.surface.raised,
    borderRadius: 12,
    height: 44,
    justifyContent: "center",
    width: 44,
  },
  cover: { borderRadius: 10, height: 96, width: 96 },
  coverFallback: {
    alignItems: "center",
    backgroundColor: colors.surface.raised,
    borderRadius: 10,
    height: 96,
    justifyContent: "center",
    width: 96,
  },
  description: { color: colors.text.secondary, fontSize: 14, marginTop: 6 },
  disabled: { opacity: 0.5 },
  failure: { color: colors.status.errorFg, fontSize: 13, marginTop: 14 },
  fill: { flex: 1 },
  form: { gap: 10, marginTop: 26 },
  header: { alignItems: "flex-start", flexDirection: "row", gap: 16 },
  headerCopy: { flex: 1 },
  heading: { color: colors.text.primary, fontSize: 24, fontWeight: "700" },
  input: {
    backgroundColor: colors.surface.raised,
    borderColor: colors.border.default,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    color: colors.text.primary,
    fontSize: 14,
    minHeight: 48,
    paddingHorizontal: 14,
  },
  label: { color: colors.text.primary, fontSize: 13, fontWeight: "700" },
  page: { flex: 1, padding: 20 },
  pressed: { opacity: 0.82 },
  previewCard: {
    borderColor: colors.border.default,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    marginTop: 20,
    padding: 16,
  },
  primaryButton: {
    alignItems: "center",
    backgroundColor: colors.action.primaryBg,
    borderRadius: 12,
    flexDirection: "row",
    gap: 8,
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: 16,
  },
  primaryButtonText: {
    color: colors.action.primaryFg,
    fontSize: 14,
    fontWeight: "700",
  },
  scopeCopy: { color: colors.text.muted, fontSize: 12, marginVertical: 14 },
}));
