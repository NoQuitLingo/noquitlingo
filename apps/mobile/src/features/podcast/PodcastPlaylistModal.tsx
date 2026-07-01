import React, { useEffect, useState } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  type ViewStyle,
} from "react-native";
import { Check, ListMusic, Plus, X } from "lucide-react-native";

import {
  STYLE_BORDER_DEFAULT,
  STYLE_PLAYER_FLOATING_SURFACE,
  STYLE_TINT_DANGER,
  STYLE_TINT_PRIMARY,
} from "../../components/podcast/podcastStyles";
import type { PodcastPlaylist } from "../../utils/podcastPlaylists";
import { colorTokens, rgbaToken } from "../../styles/tokens";

const STYLE_MODAL_BACKDROP: ViewStyle = {
  backgroundColor: rgbaToken(colorTokens.overlay.scrimRgb, 0.55),
};

interface PodcastPlaylistModalProps {
  visible: boolean;
  episodeId?: number;
  playlists: PodcastPlaylist[];
  isSaving?: boolean;
  feedbackMessage?: string | null;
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
  const [name, setName] = useState("");
  const trimmedName = name.trim();
  const hasPlaylists = playlists.length > 0;
  const shouldShowFeedback = Boolean(feedbackMessage && feedbackTone !== "success");

  useEffect(() => {
    if (!visible) {
      setName("");
    }
  }, [visible]);

  const handleCreate = () => {
    if (!trimmedName || isSaving) return;
    onCreatePlaylist(trimmedName);
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        className="flex-1 justify-end px-4 pb-6"
        style={STYLE_MODAL_BACKDROP}
      >
        <Pressable
          testID="playlist-modal-backdrop"
          accessibilityRole="button"
          accessibilityLabel="Close playlist chooser backdrop"
          onPress={onClose}
          style={StyleSheet.absoluteFill}
        />
        <View
          className="rounded-3xl border bg-surface-card p-4"
          style={STYLE_PLAYER_FLOATING_SURFACE}
        >
          <View className="mb-4 flex-row items-start justify-between gap-3">
            <View className="flex-1">
              <Text className="text-text-primary text-lg font-bold">
                {hasPlaylists
                  ? "Add to playlist"
                  : "Create your first playlist"}
              </Text>
              <Text className="mt-1 text-text-muted text-sm leading-5">
                {hasPlaylists
                  ? "Choose a playlist, or make a new one for this episode."
                  : "Name a playlist now. This episode will be added automatically."}
              </Text>
            </View>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Close playlist chooser"
              onPress={onClose}
              className="h-9 w-9 items-center justify-center rounded-full bg-surface-canvas"
            >
              <X size={18} color={colorTokens.text.muted} />
            </TouchableOpacity>
          </View>

          {shouldShowFeedback ? (
            <View
              className="mb-3 flex-row items-center gap-2 rounded-xl border px-3 py-2"
              style={
                feedbackTone === "error"
                  ? STYLE_TINT_DANGER
                  : STYLE_TINT_PRIMARY
              }
            >
              {feedbackTone === "error" ? (
                <X size={15} color={colorTokens.status.error} />
              ) : (
                <ListMusic size={15} color={colorTokens.status.info} />
              )}
              <Text className="text-text-primary flex-1 text-sm font-semibold">
                {feedbackMessage}
              </Text>
            </View>
          ) : null}

          {hasPlaylists ? (
            <View className="mb-4 gap-2">
              {playlists.slice(0, 6).map((playlist) => {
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
                    <ListMusic size={17} color={colorTokens.text.muted} />
                    <View className="ml-3 flex-1">
                      <Text
                        className="text-text-primary text-sm font-semibold"
                        numberOfLines={1}
                      >
                        {playlist.name}
                      </Text>
                      <Text className="text-text-muted mt-0.5 text-xs">
                        {playlist.items.length} episodes
                      </Text>
                    </View>
                    {alreadyAdded ? (
                      <View className="flex-row items-center gap-1">
                        <Check size={15} color={colorTokens.status.success} />
                        <Text className="text-xs font-bold text-status-success-fg">
                          Added
                        </Text>
                      </View>
                    ) : (
                      <Plus size={16} color={colorTokens.text.primary} />
                    )}
                  </TouchableOpacity>
                );
              })}
            </View>
          ) : (
            <View
              testID="playlist-empty-state"
              className="mb-4 items-center rounded-2xl border bg-surface-canvas px-4 py-5"
              style={STYLE_BORDER_DEFAULT}
            >
              <ListMusic size={34} color={colorTokens.text.muted} />
              <Text className="mt-3 text-text-primary text-sm font-bold">
                Start with this episode
              </Text>
              <Text className="mt-1 text-center text-text-muted text-xs leading-5">
                Create a playlist here instead of leaving the player.
              </Text>
            </View>
          )}

          <View className="gap-2">
            {hasPlaylists ? (
              <Text className="text-text-muted text-xs font-bold uppercase tracking-widest">
                New playlist
              </Text>
            ) : null}
            <TextInput
              testID="playlist-name-input"
              value={name}
              onChangeText={setName}
              editable={!isSaving}
              className="rounded-2xl border bg-surface-canvas px-4 py-3 text-text-primary"
              style={STYLE_BORDER_DEFAULT}
              placeholder="Playlist name"
              placeholderTextColor={colorTokens.text.muted}
              returnKeyType="done"
              onSubmitEditing={handleCreate}
            />
            <TouchableOpacity
              testID="playlist-create-button"
              accessibilityRole="button"
              accessibilityState={{ disabled: !trimmedName || isSaving }}
              disabled={!trimmedName || isSaving}
              onPress={handleCreate}
              className="items-center rounded-2xl border px-4 py-3"
              style={
                trimmedName && !isSaving ? STYLE_TINT_PRIMARY : STYLE_BORDER_DEFAULT
              }
            >
              <Text className="text-action-primary-bg text-xs font-bold uppercase tracking-widest">
                {isSaving ? "Adding..." : "Create and add"}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
