import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  ScrollView,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from "react-native";
import { isMessageDescriptor, type MessageDescriptor } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { StateTransition } from "../../components/ui/StateTransition";
import { useDelayedPending } from "../../components/ui/useDelayedPending";
import { useModalSheetMotion } from "../../components/ui/useModalSheetMotion";
import { Check, ListMusic, Plus, X } from "lucide-react-native";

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
  const {
    STYLE_TINT_DANGER,
    STYLE_TINT_PRIMARY,
    STYLE_PODCAST_EPISODE_LIST_ROW,
  } = usePodcastStyles();
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const { height } = useWindowDimensions();
  const motion = useModalSheetMotion(visible, onClose, height);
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
  const { formatter, formatMessage, t } = useI18n();
  const [name, setName] = useState("");
  const [pendingPlaylistId, setPendingPlaylistId] = useState<string | null>(
    null,
  );
  const showPending = useDelayedPending(visible && isSaving);
  const displayFeedback = isMessageDescriptor(feedbackMessage)
    ? formatMessage(feedbackMessage)
    : feedbackMessage;
  const feedback =
    displayFeedback && feedbackTone !== "success" ? (
      <View
        className="mb-3 flex-row items-center gap-2 rounded-xl border px-3 py-2"
        style={
          feedbackTone === "error" ? STYLE_TINT_DANGER : STYLE_TINT_PRIMARY
        }
      >
        {feedbackTone === "error" ? (
          <X size={15} color={colors.status.error} />
        ) : (
          <ListMusic size={15} color={colors.status.info} />
        )}
        <Text className="text-text-primary flex-1 text-sm font-semibold">
          {displayFeedback}
        </Text>
      </View>
    ) : null;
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
    if (!visible) {
      setName("");
    }
  }, [visible]);

  useEffect(() => {
    if (!isSaving) setPendingPlaylistId(null);
  }, [isSaving]);

  return (
    <PodcastSheetFrame
      motion={motion}
      height={
        showPlaylistChoices ? (playlists.length > 3 ? "90%" : "65%") : undefined
      }
      testIDPrefix="playlist-modal"
      dragHeader={
        <View className="flex-row items-start justify-between gap-3 p-4">
          <View className="flex-1">
            <Text className="text-text-primary text-lg font-bold">
              {t(
                showPlaylistChoices
                  ? "podcast:playlists.addTitle"
                  : hasEpisode
                    ? "podcast:playlists.firstTitle"
                    : "podcast:playlists.createTitle",
              )}
            </Text>
            {hasEpisode && !showPlaylistChoices ? (
              <Text className="mt-1 text-text-muted text-sm leading-5">
                {t("podcast:playlists.firstDescription")}
              </Text>
            ) : null}
          </View>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={t("podcast:playlists.closeChooser")}
            onPress={onClose}
            className="h-9 w-9 items-center justify-center rounded-full bg-surface-canvas"
          >
            <X size={18} color={colors.text.muted} />
          </TouchableOpacity>
        </View>
      }
    >
      {showPlaylistChoices ? (
        <View className="flex-1 px-4 pb-4">
          {feedback}
          <ScrollView
            className="mb-4 flex-1"
            contentContainerStyle={themedStyles.listContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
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
                    pressed && !isSaving ? themedStyles.optionPressed : null,
                  ]}
                >
                  <View style={themedStyles.coverStage}>
                    <PodcastPlaylistCoverStack
                      coverImageUrls={coverImageUrls[playlist.id]}
                      compact
                    />
                  </View>
                  <View style={themedStyles.optionCopy}>
                    <Text style={themedStyles.optionName} numberOfLines={1}>
                      {playlist.name}
                    </Text>
                    <Text style={themedStyles.optionCount}>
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
          <View className="gap-2">
            <Text className="text-text-muted text-xs font-bold uppercase tracking-widest">
              {t("podcast:playlists.newPlaylist")}
            </Text>
            {createForm}
          </View>
        </View>
      ) : (
        <ScrollView
          style={themedStyles.createBody}
          contentContainerStyle={themedStyles.createBodyContent}
          keyboardShouldPersistTaps="handled"
        >
          {feedback}
          {createForm}
        </ScrollView>
      )}
    </PodcastSheetFrame>
  );
}

const styles = createThemedStyles(({ colors }) => ({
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
