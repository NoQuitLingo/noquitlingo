import React, { useEffect, useState } from "react";
import { ScrollView, Text, TouchableOpacity, View } from "react-native";
import { isMessageDescriptor, type MessageDescriptor } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { Check, ListMusic, Plus, X } from "lucide-react-native";

import { usePodcastStyles } from "../../components/podcast/podcastStyles";
import type { PodcastPlaylist } from "../../utils/podcastPlaylists";
import { NativeBottomSheet } from "../../components/ui/NativeBottomSheet";
import { PodcastPlaylistCreateForm } from "./PodcastPlaylistCreateForm";
import { useMobileTheme } from "../../theme/mobileThemeContext";

interface PodcastPlaylistModalProps {
  visible: boolean;
  episodeId?: number;
  playlists: PodcastPlaylist[];
  isSaving?: boolean;
  feedbackMessage?: MessageDescriptor | string | null;
  feedbackTone?: "success" | "error" | "info";
  onClose: () => void;
  onCreatePlaylist: (name: string) => void;
  onSelectPlaylist: (playlistId: string) => void;
}

export function PodcastPlaylistModal({
  visible,
  episodeId,
  playlists,
  isSaving = false,
  feedbackMessage,
  feedbackTone = "success",
  onClose,
  onCreatePlaylist,
  onSelectPlaylist,
}: PodcastPlaylistModalProps) {
  const { STYLE_TINT_DANGER, STYLE_TINT_PRIMARY, STYLE_BORDER_DEFAULT } =
    usePodcastStyles();
  const { colors } = useMobileTheme();
  const { formatter, formatMessage, t } = useI18n();
  const [name, setName] = useState("");
  const hasPlaylists = playlists.length > 0;
  const shouldShowFeedback = Boolean(
    feedbackMessage && feedbackTone !== "success",
  );
  const displayFeedback = isMessageDescriptor(feedbackMessage)
    ? formatMessage(feedbackMessage)
    : feedbackMessage;

  useEffect(() => {
    if (!visible) {
      setName("");
    }
  }, [visible]);

  return (
    <NativeBottomSheet
      visible={visible}
      onDismiss={onClose}
      snapPoints={["65%", "100%"]}
      initialIndex={hasPlaylists && playlists.length > 3 ? 1 : 0}
      backdropTestID="playlist-modal-backdrop"
      testID="playlist-modal-sheet"
    >
      <View className="flex-1 bg-surface-card p-4">
        <View className="mb-4 flex-row items-start justify-between gap-3">
          <View className="flex-1">
            <Text className="text-text-primary text-lg font-bold">
              {hasPlaylists
                ? t("podcast:playlists.addTitle")
                : t("podcast:playlists.firstTitle")}
            </Text>
            <Text className="mt-1 text-text-muted text-sm leading-5">
              {hasPlaylists
                ? t("podcast:playlists.addDescription")
                : t("podcast:playlists.firstDescription")}
            </Text>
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

        {shouldShowFeedback ? (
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
        ) : null}

        {hasPlaylists ? (
          <ScrollView
            className="mb-4 flex-1"
            contentContainerStyle={{ gap: 8 }}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {playlists.map((playlist) => {
              const alreadyAdded =
                episodeId != null &&
                playlist.items.some((item) => item.episodeId === episodeId);

              return (
                <TouchableOpacity
                  key={playlist.id}
                  testID={`playlist-option-${playlist.id}`}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: isSaving || alreadyAdded }}
                  disabled={isSaving || alreadyAdded}
                  onPress={() => {
                    if (!isSaving && !alreadyAdded) {
                      onSelectPlaylist(playlist.id);
                    }
                  }}
                  className="flex-row items-center rounded-2xl border bg-surface-canvas px-3 py-3"
                  style={STYLE_BORDER_DEFAULT}
                >
                  <ListMusic size={17} color={colors.text.muted} />
                  <View className="ml-3 flex-1">
                    <Text
                      className="text-text-primary text-sm font-semibold"
                      numberOfLines={1}
                    >
                      {playlist.name}
                    </Text>
                    <Text className="text-text-muted mt-0.5 text-xs">
                      {t("podcast:counts.episode", {
                        count: playlist.items.length,
                        formattedCount: formatter.formatNumber(
                          playlist.items.length,
                        ),
                      })}
                    </Text>
                  </View>
                  {alreadyAdded ? (
                    <Check size={15} color={colors.status.success} />
                  ) : (
                    <Plus size={16} color={colors.text.primary} />
                  )}
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        ) : (
          <View
            testID="playlist-empty-state"
            className="mb-4 items-center rounded-2xl border bg-surface-canvas px-4 py-5"
            style={STYLE_BORDER_DEFAULT}
          >
            <ListMusic size={34} color={colors.text.muted} />
            <Text className="mt-3 text-text-primary text-sm font-bold">
              {t("podcast:playlists.startWithEpisode")}
            </Text>
            <Text className="mt-1 text-center text-text-muted text-xs leading-5">
              {t("podcast:playlists.startWithEpisodeDescription")}
            </Text>
          </View>
        )}

        <View className="gap-2">
          {hasPlaylists ? (
            <Text className="text-text-muted text-xs font-bold uppercase tracking-widest">
              {t("podcast:playlists.newPlaylist")}
            </Text>
          ) : null}
          <PodcastPlaylistCreateForm
            name={name}
            onNameChange={setName}
            onSubmit={onCreatePlaylist}
            isSaving={isSaving}
            submitLabel={t("podcast:playlists.createAndAdd")}
            savingLabel={t("podcast:playlists.adding")}
          />
        </View>
      </View>
    </NativeBottomSheet>
  );
}
