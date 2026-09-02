import { useEffect, useState } from "react";
import { Text, TouchableOpacity, View } from "react-native";
import { X } from "lucide-react-native";

import { NativeBottomSheet } from "../../components/ui/NativeBottomSheet";
import { getMobileActionFailureFeedback } from "../../utils/mobileActionFailure";
import { PodcastPlaylistCreateForm } from "./PodcastPlaylistCreateForm";
import { useMobileTheme } from "../../theme/mobileThemeContext";

interface PodcastPlaylistEditorSheetProps {
  visible: boolean;
  onClose: () => void;
  onCreate: (name: string) => Promise<void> | void;
}

const getPlaylistCreationErrorMessage = (error: unknown) => {
  if (
    error instanceof Error &&
    /\bname already exists\b/i.test(error.message)
  ) {
    return "A playlist with this name already exists.";
  }

  return getMobileActionFailureFeedback(
    error,
    {
      title: "Playlist not created",
      message: "The playlist wasn't created. Try again.",
    },
    { operation: "podcast.playlist.create" },
  ).message;
};

export function PodcastPlaylistEditorSheet({
  visible,
  onClose,
  onCreate,
}: PodcastPlaylistEditorSheetProps) {
  const { colors } = useMobileTheme();
  const [name, setName] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");

  useEffect(() => {
    if (!visible) {
      setName("");
      setErrorMessage("");
    }
  }, [visible]);

  const handleCreate = async (trimmedName: string) => {
    if (isSaving) return;
    setIsSaving(true);
    setErrorMessage("");
    try {
      await onCreate(trimmedName);
      setName("");
      onClose();
    } catch (error) {
      setErrorMessage(getPlaylistCreationErrorMessage(error));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <NativeBottomSheet
      visible={visible}
      onDismiss={onClose}
      backdropTestID="playlist-editor-backdrop"
      testID="playlist-editor-sheet"
    >
      <View className="bg-surface-card p-4 pb-6">
        <View className="mb-4 flex-row items-start justify-between gap-3">
          <View className="flex-1">
            <Text
              accessibilityRole="header"
              className="text-text-primary text-lg font-bold"
            >
              Create playlist
            </Text>
            <Text className="mt-1 text-text-muted text-sm">
              Give this listening queue a memorable name.
            </Text>
          </View>
          <TouchableOpacity
            accessibilityLabel="Close playlist editor"
            accessibilityRole="button"
            className="h-9 w-9 items-center justify-center rounded-full bg-surface-canvas"
            onPress={onClose}
          >
            <X size={18} color={colors.text.muted} />
          </TouchableOpacity>
        </View>
        <PodcastPlaylistCreateForm
          name={name}
          onNameChange={(value) => {
            setName(value);
            if (errorMessage) setErrorMessage("");
          }}
          onSubmit={(value) => void handleCreate(value)}
          isSaving={isSaving}
          errorMessage={errorMessage}
          inputTestID="playlist-editor-name-input"
          buttonTestID="playlist-editor-create-button"
        />
      </View>
    </NativeBottomSheet>
  );
}
