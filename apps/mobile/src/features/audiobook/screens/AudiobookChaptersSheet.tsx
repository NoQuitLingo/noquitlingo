import { useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Platform, View } from "react-native";
import { LayoutText as Text } from "../../../components/ui/ChromeText";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  Check,
  Download,
  Play,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react-native";
import type { AudiobookBook, AudiobookChapter } from "@noquitlingo/api";
import { useI18n } from "@noquitlingo/i18n/react";
import { StateTransition } from "../../../components/ui/StateTransition";

import { useAudiobookChapterDownloads } from "../useAudiobookChapterDownloads";
import { NativeBottomSheet } from "../../../components/ui/NativeBottomSheet";
import {
  getSafeSidePadding,
  useMobileWindowFrame,
  useMobileWindowInsets,
} from "../../../lib/mobileWindowInsets";
import { confirmNativeDialog } from "../../../components/ui/nativeDialog";
import { NativeDialogHost } from "../../../components/ui/NativeDialogHost";
import { resolveSourceListCoverUrl } from "../../sources/sourceCoverUrl";
import { showNativeNotice } from "../../../components/ui/nativeNotice";
import { reportMobileActionFailure } from "../../../utils/mobileActionFailure";
import { StyledPressable } from "../../../components/ui/StyledPressable";
import { createThemedStyles } from "../../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";

const CHAPTER_SHEET_FRACTION = 0.75;
const CHAPTER_SHEET_HANDLE_PADDING = 16;
const MIN_CHAPTER_ROW_HEIGHT = 64;
const MAX_HEADING_SCALE = 2;

export function AudiobookChaptersSheet({
  book,
  currentTrackId,
  visible = true,
  onRequestClose,
  onDismiss,
  onSelect,
  onRemoved,
  selectingTrackId,
}: {
  book: AudiobookBook;
  currentTrackId: string | null;
  visible?: boolean;
  onRequestClose?: () => void;
  onDismiss: () => void;
  onSelect: (chapter: AudiobookChapter) => void;
  onRemoved?: () => void;
  selectingTrackId: string | null;
}) {
  const { formatter, t } = useI18n();
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(chapterStyles);
  const insets = useSafeAreaInsets();
  const windowInsets = useMobileWindowInsets();
  const { height, width, fontScale } = useMobileWindowFrame();
  const bottomInset =
    Platform.OS === "ios" ? windowInsets.bottom : insets.bottom;
  const { data: downloads, actions: downloadActions } =
    useAudiobookChapterDownloads(book);
  const chapters = book.chapters;
  // Retain the usual three-quarter sheet in portrait. Only cap unused
  // space when a short landscape pane competes with the player.
  // Dynamic Type scales the label, not the handle, hit targets or padding.
  const scale = Math.max(1, fontScale);
  // The single-line heading fits inside the close target at its scale cap.
  const headingHeight = 44 + 8 + 1;
  const rowHeight = Math.max(MIN_CHAPTER_ROW_HEIGHT, 20 * scale + 28) + 1;
  const shortListHeight =
    CHAPTER_SHEET_HANDLE_PADDING +
    headingHeight +
    (chapters.length + (downloads.supported ? 1 : 0)) * rowHeight;
  const iosDetentHeight = Math.round(
    Math.min(
      width > height ? shortListHeight : Infinity,
      Math.max(0, height - insets.top - bottomInset) * CHAPTER_SHEET_FRACTION,
    ),
  );
  const usesFixedIosHeight = Platform.OS === "ios" && iosDetentHeight > 0;
  // A reverse turn puts the camera at the bottom, in the path of the last
  // row's download control. Inset the controls, not the selected background.
  const { left, right } = windowInsets;
  const fullBleed =
    usesFixedIosHeight &&
    Platform.OS === "ios" &&
    !Platform.isPad &&
    onRequestClose &&
    (left > 0 || right > 0);
  const topCorner = width > height ? left > right : right > left;
  const protectHeading =
    fullBleed &&
    (left === right ||
      (topCorner &&
        height - bottomInset - iosDetentHeight < 2 * Math.max(left, right)));
  const protectRows = fullBleed && (!topCorner || protectHeading);
  const rowInset = protectRows
    ? getSafeSidePadding(windowInsets, 8)
    : undefined;
  const initialChapterCount = usesFixedIosHeight
    ? Math.max(12, Math.ceil(iosDetentHeight / MIN_CHAPTER_ROW_HEIGHT))
    : 12;
  const [removingDownloads, setRemovingDownloads] = useState(false);
  const orderedChapters = useMemo(
    () =>
      [...chapters].sort(
        (left, right) => left.display_order - right.display_order,
      ),
    [chapters],
  );

  const content = (
    <>
      <View
        style={[
          styles.header,
          protectHeading && getSafeSidePadding(windowInsets, 16),
        ]}
      >
        <Text
          accessibilityRole="header"
          style={styles.heading}
          maxFontSizeMultiplier={MAX_HEADING_SCALE}
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.75}
        >
          {t("content:audiobook.chapters")}
        </Text>
        <StyledPressable
          accessibilityLabel={t("content:audiobook.closeChapters")}
          accessibilityRole="button"
          onPress={onRequestClose ?? onDismiss}
          style={styles.closeButton}
        >
          <X color={colors.text.secondary} size={22} />
        </StyledPressable>
      </View>
      {downloads.supported &&
      downloads.ready &&
      downloads.downloaded.size > 0 ? (
        <StyledPressable
          accessibilityRole="button"
          disabled={removingDownloads}
          onPress={async () => {
            const confirmed = await confirmNativeDialog({
              title: t("content:audiobook.removeDownloads"),
              message: t("content:audiobook.removeRetainsLearning", {
                title: book.title,
              }),
              confirmLabel: t("content:audiobook.confirmRemoveDownloads"),
              coverUri: resolveSourceListCoverUrl(book),
              role: "destructive",
            });
            if (!confirmed) return;
            setRemovingDownloads(true);
            try {
              await downloadActions.removeAll();
              onRemoved?.();
            } catch (error) {
              reportMobileActionFailure(error, {
                operation: "audiobook.downloads.remove",
              });
              showNativeNotice({
                message: t("content:audiobook.removeDownloadsFailedNotice"),
                tone: "warning",
                dedupeKey: `audiobook-remove-downloads-${book.id}`,
              });
            } finally {
              setRemovingDownloads(false);
            }
          }}
          style={[styles.removeDownloadsButton, rowInset]}
        >
          <Trash2 color={colors.text.secondary} size={17} />
          <Text style={styles.removeDownloadsLabel} maxFontSizeMultiplier={1.8}>
            {t("content:audiobook.removeDownloads")}
          </Text>
        </StyledPressable>
      ) : null}
      {downloads.supported && downloads.readFailed ? (
        <View style={[styles.readFailure, rowInset]}>
          <Text
            style={[styles.downloadStatus, { flexShrink: 1 }]}
            maxFontSizeMultiplier={1.8}
          >
            {t("content:audiobook.loadFailed")}
          </Text>
          <StyledPressable
            accessibilityRole="button"
            onPress={() => void downloadActions.retryRead()}
            style={styles.downloadButton}
          >
            <Text style={styles.downloadStatus} maxFontSizeMultiplier={1.8}>
              {t("common:actions.retry")}
            </Text>
          </StyledPressable>
        </View>
      ) : null}
      <FlatList
        style={styles.list}
        data={orderedChapters}
        keyExtractor={(chapter) => chapter.track_id}
        extraData={{ currentTrackId, selectingTrackId, downloads }}
        initialNumToRender={initialChapterCount}
        maxToRenderPerBatch={8}
        windowSize={5}
        contentContainerStyle={{ paddingBottom: Math.max(16, bottomInset) }}
        renderItem={({ item }) => {
          const selected = item.track_id === currentTrackId;
          const busy = item.track_id === selectingTrackId;
          const disabled =
            item.availability !== "available" || selectingTrackId !== null;
          const downloaded = downloads.downloaded.has(item.track_id);
          const task = downloads.active.get(item.track_id);
          const downloading =
            Boolean(task) || downloads.pending.has(item.track_id);
          const failed = downloads.failed.has(item.track_id);
          const downloadStatus = downloaded
            ? t("content:audiobook.downloaded")
            : failed
              ? t("content:audiobook.downloadFailed")
              : downloading
                ? t(
                    task?.stage === "preparing" || !task
                      ? "content:audiobook.preparingDownload"
                      : "content:audiobook.downloading",
                  )
                : t("content:audiobook.notDownloaded");
          return (
            <View
              style={[
                styles.row,
                rowInset,
                selected ? styles.selectedRow : null,
              ]}
            >
              <StyledPressable
                accessibilityRole="button"
                accessibilityState={{ selected, disabled, busy }}
                disabled={disabled}
                onPress={() => onSelect(item)}
                style={({ pressed }) => [
                  styles.chapterButton,
                  pressed ? styles.pressedRow : null,
                  disabled && !busy ? styles.disabledRow : null,
                ]}
              >
                {busy ? (
                  <ActivityIndicator color={colors.text.primary} size="small" />
                ) : (
                  <Play
                    color={selected ? colors.text.primary : colors.text.muted}
                    size={18}
                  />
                )}
                <View style={styles.chapterCopy}>
                  <Text
                    numberOfLines={2}
                    style={[
                      styles.title,
                      selected ? styles.selectedTitle : null,
                    ]}
                  >
                    {formatter.formatNumber(item.display_order + 1)} ·{" "}
                    {item.title}
                  </Text>
                  {downloads.supported && !downloaded ? (
                    <Text style={styles.downloadStatus}>
                      {downloadStatus}
                      {task?.progress != null
                        ? ` ${formatter.formatNumber(task.progress, { style: "percent", maximumFractionDigits: 0 })}`
                        : ""}
                    </Text>
                  ) : null}
                </View>
              </StyledPressable>
              {downloads.supported ? (
                <StyledPressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    downloaded
                      ? t("content:audiobook.downloaded")
                      : task
                        ? t("common:actions.cancel")
                        : t(
                            failed
                              ? "content:audiobook.retryChapterDownload"
                              : "content:audiobook.downloadChapter",
                            { title: item.title },
                          )
                  }
                  accessibilityHint={item.title}
                  disabled={
                    downloaded ||
                    (!task &&
                      (downloading ||
                        !downloads.ready ||
                        item.availability !== "available"))
                  }
                  onPress={() =>
                    void (task
                      ? downloadActions.cancel(item)
                      : downloadActions.download(item))
                  }
                  style={({ pressed }) => [
                    styles.downloadButton,
                    pressed ? styles.pressedRow : null,
                  ]}
                >
                  <StateTransition
                    stateKey={downloaded ? "downloaded" : "not-downloaded"}
                    animate={downloaded}
                  >
                    {downloaded ? (
                      <Check color={colors.status.successFg} size={20} />
                    ) : task ? (
                      <X color={colors.text.secondary} size={20} />
                    ) : downloading ? (
                      <ActivityIndicator
                        color={colors.text.muted}
                        size="small"
                      />
                    ) : failed ? (
                      <RefreshCw color={colors.text.secondary} size={20} />
                    ) : (
                      <Download color={colors.text.secondary} size={20} />
                    )}
                  </StateTransition>
                </StyledPressable>
              ) : null}
            </View>
          );
        }}
      />
      {visible && <NativeDialogHost modal />}
    </>
  );
  return (
    <NativeBottomSheet
      visible={visible}
      iosRequestClose={onRequestClose}
      onDismiss={onDismiss}
      snapPoints={[usesFixedIosHeight ? iosDetentHeight : "75%"]}
      testID="audiobook-player-chapters-sheet"
    >
      {usesFixedIosHeight ? (
        // Expo UI can report its host height after the animation starts.
        // Reserve the same height as the detent, less the native handle padding.
        <View
          style={{
            flex: 1,
            minHeight: Math.max(
              0,
              iosDetentHeight - CHAPTER_SHEET_HANDLE_PADDING,
            ),
          }}
        >
          {content}
        </View>
      ) : (
        content
      )}
    </NativeBottomSheet>
  );
}

const chapterStyles = createThemedStyles(({ colors }) => ({
  header: {
    alignItems: "center",
    borderBottomColor: colors.border.default,
    borderBottomWidth: 1,
    flexDirection: "row",
    paddingHorizontal: 16,
    paddingBottom: 8,
  },
  heading: {
    color: colors.text.primary,
    flex: 1,
    fontSize: 18,
    fontWeight: "700",
  },
  closeButton: {
    alignItems: "center",
    justifyContent: "center",
    height: 44,
    width: 44,
  },
  list: { flex: 1, minHeight: 0 },
  removeDownloadsButton: {
    alignItems: "center",
    alignSelf: "flex-start",
    flexDirection: "row",
    gap: 6,
    minHeight: 44,
    marginHorizontal: 12,
    paddingHorizontal: 8,
  },
  removeDownloadsLabel: {
    flexShrink: 1,
    color: colors.text.secondary,
    fontSize: 12,
    fontWeight: "600",
  },
  chapterCopy: { flex: 1, gap: 4 },
  chapterButton: {
    alignItems: "center",
    flex: 1,
    flexDirection: "row",
    gap: 12,
    minHeight: MIN_CHAPTER_ROW_HEIGHT,
    paddingVertical: 14,
    paddingHorizontal: 12,
  },
  downloadButton: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: 8,
  },
  downloadStatus: { color: colors.text.muted, fontSize: 11 },
  readFailure: {
    paddingHorizontal: 16,
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
  },
  row: {
    alignItems: "center",
    borderBottomColor: colors.border.default,
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: 12,
    minHeight: MIN_CHAPTER_ROW_HEIGHT,
    paddingHorizontal: 8,
  },
  selectedRow: { backgroundColor: colors.surface.subtle },
  pressedRow: { backgroundColor: colors.surface.cardHover },
  disabledRow: { opacity: 0.5 },
  title: {
    color: colors.text.secondary,
    fontSize: 14,
    lineHeight: 20,
  },
  selectedTitle: { color: colors.text.primary, fontWeight: "700" },
}));
