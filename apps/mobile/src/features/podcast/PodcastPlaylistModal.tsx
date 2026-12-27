import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Keyboard,
  Platform,
  ScrollView,
  TouchableOpacity,
  View,
} from "react-native";
import type { MessageDescriptor } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { LayoutText as Text } from "../../components/ui/ChromeText";
import { StateTransition } from "../../components/ui/StateTransition";
import { useDelayedPending } from "../../components/ui/useDelayedPending";
import { useModalFrame } from "../../components/ui/modalLayout";
import { isBoundedViewport } from "../../lib/mobileWindowInsets";
import { useModalSheetMotion } from "../../components/ui/useModalSheetMotion";
import { Check, Plus, X } from "lucide-react-native";
import { NativeNoticeHost } from "../../components/ui/NativeNoticeHost";
import {
  dismissNativeNotice,
  showNativeNotice,
} from "../../components/ui/nativeNotice";

import { usePodcastStyles } from "../../components/podcast/podcastStyles";
import type { PodcastPlaylist } from "../../utils/podcastPlaylists";
import { PodcastSheetFrame } from "./PodcastSheetFrame";
import { StyledPressable } from "../../components/ui/StyledPressable";
import { PodcastPlaylistCreateForm } from "./PodcastPlaylistCreateForm";
import { PodcastPlaylistCoverStack } from "./PodcastPlaylistCoverStack";
import { usePodcastPlaylistCovers } from "./usePodcastPlaylistCovers";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";

interface PodcastPlaylistModalProps {
  visible: boolean;
  inPlayer?: boolean;
  episodeId?: number;
  playlists: PodcastPlaylist[];
  coverImageUrls?: Record<string, string[]>;
  isSaving?: boolean;
  feedbackMessage?: MessageDescriptor | string | null;
  feedbackTone?: "success" | "error" | "info";
  onClose: () => void;
  /** Return true only after creation (and episode addition, if requested) succeeds. */
  onCreatePlaylist: (name: string) => Promise<boolean>;
  onSelectPlaylist: (playlistId: string, shouldInclude: boolean) => void;
}

export function PodcastPlaylistModal(props: PodcastPlaylistModalProps) {
  const opened = useRef(props.visible);
  useLayoutEffect(() => {
    if (props.visible) opened.current = true;
  }, [props.visible]);
  // Do not build the chooser on library entry. After its first presentation,
  // retain the same body so the frame still owns closing motion and state reset.
  return props.visible || opened.current ? (
    <PodcastPlaylistModalContent {...props} />
  ) : null;
}

function PodcastPlaylistModalContent({
  visible,
  inPlayer,
  episodeId,
  playlists,
  coverImageUrls: providedCoverImageUrls,
  isSaving = false,
  feedbackMessage,
  feedbackTone = "success",
  onClose,
  onCreatePlaylist,
  onSelectPlaylist,
}: PodcastPlaylistModalProps) {
  const { STYLE_PODCAST_EPISODE_LIST_ROW } = usePodcastStyles();
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const frame = useModalFrame();
  const { height, width } = frame;
  const split = Platform.OS === "ios" && width > height;
  const compact = Platform.OS === "ios" && height < (split ? 500 : 720);
  const constrained =
    isBoundedViewport(frame) || compact || frame.fontScale > 1.3;
  // Normally the percentage is relative to the space above the keyboard.
  // On a short pane this can squeeze the choices to zero, so shrink a
  // window-sized sheet instead, without replacing the focused input.
  const large = playlists.length > 3;
  const chooserHeight =
    Platform.OS === "ios" && constrained
      ? compact && split
        ? "100%"
        : height * (large ? 0.9 : 0.65)
      : large
        ? "90%"
        : "65%";
  const motion = useModalSheetMotion(
    visible,
    () => {
      if (Platform.OS === "ios") Keyboard.dismiss();
      onClose();
    },
    height,
    true,
  );
  const hasEpisode =
    typeof episodeId === "number" &&
    Number.isSafeInteger(episodeId) &&
    episodeId > 0;
  const showPlaylistChoices = hasEpisode && playlists.length > 0;
  const loadedCoverImageUrls = usePodcastPlaylistCovers(
    playlists,
    visible && showPlaylistChoices && providedCoverImageUrls === undefined
      ? "online"
      : "disabled",
  );
  const coverImageUrls = providedCoverImageUrls ?? loadedCoverImageUrls;
  const { formatter, t } = useI18n();
  const [name, setName] = useState("");
  const [pendingPlaylistId, setPendingPlaylistId] = useState<string | null>(
    null,
  );
  const showPending = useDelayedPending(visible && isSaving);
  // Neither scroll pane is guaranteed to be at the top with the keyboard open.
  useEffect(() => {
    if (!visible || isSaving || !feedbackMessage || feedbackTone === "success")
      return;
    const id = showNativeNotice({
      message: feedbackMessage,
      tone: feedbackTone === "error" ? "warning" : "info",
    });
    return () => dismissNativeNotice(id);
  }, [visible, isSaving, feedbackMessage, feedbackTone]);
  const createAndAddLabel = hasEpisode
    ? t("podcast:playlists.createAndAdd")
    : undefined;
  const createForm = (
    <PodcastPlaylistCreateForm
      name={name}
      onNameChange={setName}
      onSubmit={async (submittedName) => {
        if (await onCreatePlaylist(submittedName)) {
          setName((draft) => (draft === name ? "" : draft));
        }
      }}
      isSaving={isSaving}
      submitLabel={createAndAddLabel}
      savingLabel={
        hasEpisode && showPending && !pendingPlaylistId
          ? t("podcast:playlists.adding")
          : createAndAddLabel
      }
    />
  );

  useEffect(() => {
    if (!visible && Platform.OS === "ios") Keyboard.dismiss();
  }, [visible]);

  // Keep the draft painted during dismissal. A reopen that interrupts the
  // exit still starts a new draft, before the old one can become editable.
  useLayoutEffect(() => {
    if (!motion.presented || visible) setName("");
  }, [motion.presented, visible]);

  useEffect(() => {
    if (!isSaving) setPendingPlaylistId(null);
  }, [isSaving]);

  return (
    <PodcastSheetFrame
      inPlayer={inPlayer}
      motion={motion}
      height={showPlaylistChoices ? chooserHeight : undefined}
      testIDPrefix="playlist-modal"
      noticeHost={<NativeNoticeHost />}
      dragHeader={
        <View
          className={
            constrained
              ? "flex-row items-center justify-between gap-3 px-4"
              : "flex-row items-start justify-between gap-3 p-4"
          }
          style={constrained && { paddingVertical: compact ? 4 : 16 }}
        >
          <View className={constrained ? "flex-1 items-start" : "flex-1"}>
            <Text
              accessibilityRole="header"
              className="text-text-primary text-lg font-bold"
              style={constrained && { fontSize: 16, lineHeight: 24 }}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.75}
              maxFontSizeMultiplier={1.8}
            >
              {t(
                showPlaylistChoices
                  ? "podcast:playlists.addTitle"
                  : hasEpisode
                    ? "podcast:playlists.firstTitle"
                    : "podcast:playlists.createTitle",
              )}
            </Text>
            {hasEpisode && !showPlaylistChoices && !compact ? (
              <Text className="mt-1 text-text-muted text-sm leading-5">
                {t("podcast:playlists.firstDescription")}
              </Text>
            ) : null}
          </View>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={t("podcast:playlists.closeChooser")}
            onPress={motion.close}
            className="h-9 w-9 items-center justify-center rounded-full bg-surface-canvas"
            hitSlop={6}
            style={constrained && { width: 44, height: 44 }}
          >
            <X size={18} color={colors.text.muted} />
          </TouchableOpacity>
        </View>
      }
    >
      {showPlaylistChoices ? (
        ({ upperPadding, footerMaxHeight }) => (
          <View
            className="flex-1 mx-4 pb-4"
            style={
              constrained && { paddingBottom: split ? 0 : compact ? 6 : 16 }
            }
          >
            <ScrollView
              className="mb-4"
              style={[
                themedStyles.choices,
                split
                  ? [themedStyles.half, { marginBottom: 0 }]
                  : compact && { marginBottom: 8 },
              ]}
              contentContainerStyle={[
                themedStyles.listContent,
                split ? { paddingEnd: 8 } : upperPadding,
              ]}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={constrained}
            >
              {playlists.map((playlist) => {
                const alreadyAdded = playlist.items.some(
                  (item) => item.episodeId === episodeId,
                );
                const isPending = isSaving && pendingPlaylistId === playlist.id;

                return (
                  <StyledPressable
                    key={playlist.id}
                    testID={`playlist-option-${playlist.id}`}
                    accessibilityLabel={playlist.name}
                    accessibilityRole="checkbox"
                    accessibilityState={{
                      checked: alreadyAdded,
                      disabled: isSaving,
                      busy: isPending,
                    }}
                    disabled={isSaving}
                    onPress={() => {
                      if (!isSaving) {
                        setPendingPlaylistId(playlist.id);
                        onSelectPlaylist(playlist.id, !alreadyAdded);
                      }
                    }}
                    style={({ pressed }) => [
                      STYLE_PODCAST_EPISODE_LIST_ROW,
                      themedStyles.option,
                      compact && themedStyles.compactOption,
                      !compact &&
                        split &&
                        playlists.length >= 3 &&
                        themedStyles.denseOption,
                      pressed && !isSaving ? themedStyles.optionPressed : null,
                    ]}
                  >
                    <View
                      style={
                        compact
                          ? themedStyles.smallCover
                          : themedStyles.coverStage
                      }
                    >
                      <PodcastPlaylistCoverStack
                        coverImageUrls={coverImageUrls[playlist.id]}
                        compact
                      />
                    </View>
                    <View style={themedStyles.optionCopy}>
                      <Text
                        style={themedStyles.optionName}
                        numberOfLines={1}
                        maxFontSizeMultiplier={compact ? 1.6 : 1.8}
                      >
                        {playlist.name}
                      </Text>
                      <Text
                        style={themedStyles.optionCount}
                        numberOfLines={1}
                        maxFontSizeMultiplier={compact ? 1.5 : 1.7}
                        adjustsFontSizeToFit
                        minimumFontScale={0.8}
                      >
                        {t("podcast:counts.episode", {
                          count: playlist.items.length,
                          formattedCount: formatter.formatNumber(
                            playlist.items.length,
                          ),
                        })}
                      </Text>
                    </View>
                    <View style={themedStyles.optionStatus}>
                      <StateTransition
                        stateKey={
                          isPending && showPending
                            ? "saving"
                            : alreadyAdded
                              ? "added"
                              : "not-added"
                        }
                        animate={!(isPending && showPending)}
                      >
                        {isPending && showPending ? (
                          <ActivityIndicator
                            size="small"
                            color={colors.text.muted}
                          />
                        ) : alreadyAdded ? (
                          <Check size={15} color={colors.status.success} />
                        ) : (
                          <Plus size={16} color={colors.text.primary} />
                        )}
                      </StateTransition>
                    </View>
                  </StyledPressable>
                );
              })}
            </ScrollView>
            {/* Keep the same input mounted while folding with the keyboard open. */}
            <ScrollView
              style={
                split
                  ? [themedStyles.half, themedStyles.splitForm]
                  : [themedStyles.createBody, { maxHeight: footerMaxHeight }]
              }
              contentContainerStyle={[
                constrained && themedStyles.formContent,
                split && { paddingStart: 8 },
              ]}
              contentContainerClassName="gap-2"
              keyboardShouldPersistTaps="handled"
            >
              {!(compact && split) && (
                <Text
                  className="self-start text-text-muted text-xs font-bold uppercase tracking-widest"
                  style={constrained && { fontSize: 11, lineHeight: 14 }}
                  maxFontSizeMultiplier={1.7}
                >
                  {t("podcast:playlists.newPlaylist")}
                </Text>
              )}
              {createForm}
            </ScrollView>
          </View>
        )
      ) : (
        <ScrollView
          style={themedStyles.createBody}
          contentContainerStyle={themedStyles.createBodyContent}
          keyboardShouldPersistTaps="handled"
        >
          {compact && hasEpisode && (
            <Text className="mb-2 text-text-muted text-sm leading-5">
              {t("podcast:playlists.firstDescription")}
            </Text>
          )}
          {createForm}
        </ScrollView>
      )}
    </PodcastSheetFrame>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  // Keep both scrollers on a vertical axis. Changing the parent's flex
  // direction can reuse the focused form's height as a column width or
  // shrink it by a button's height on the return to portrait.
  choices: { flex: 1 },
  half: { width: "50%" },
  splitForm: { position: "absolute", top: 0, bottom: 0, end: 0 },
  formContent: { gap: 8 },
  createBody: { flexGrow: 0, flexShrink: 1 },
  createBodyContent: { paddingHorizontal: 16, paddingBottom: 16 },
  option: {
    alignItems: "center",
    flexDirection: "row",
    gap: 16,
    minHeight: 84,
    paddingHorizontal: 8,
    paddingVertical: 14,
  },
  // Preserve a full cover and both scaled labels, but spend less of the
  // keyboard-reduced list on gutters before requiring a scroll.
  denseOption: { minHeight: 68, paddingVertical: 4 },
  compactOption: { minHeight: 46, paddingVertical: 2, gap: 12 },
  smallCover: { width: 36, height: 36 },
  listContent: {
    paddingTop: 2,
    paddingBottom: 4,
  },
  optionPressed: {
    backgroundColor: colors.surface.raisedHover,
  },
  optionStatus: {
    alignItems: "center",
    height: 24,
    justifyContent: "center",
    width: 24,
  },
  coverStage: {
    height: 52,
    width: 52,
  },
  optionCopy: {
    flex: 1,
    alignItems: "flex-start",
    gap: 2,
    minWidth: 0,
  },
  optionName: {
    color: colors.text.primary,
    fontSize: 14,
    lineHeight: 18,
  },
  optionCount: {
    color: colors.text.muted,
    fontSize: 12,
  },
}));
