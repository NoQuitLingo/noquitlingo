import { useEffect, useState } from "react";
import { Text, TouchableOpacity, View } from "react-native";
import {
  message as describeMessage,
  type I18nRuntime,
} from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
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

const getPlaylistCreationErrorMessage = (
  error: unknown,
  t: I18nRuntime["t"],
) => {
  if (
    error instanceof Error &&
    /\bname already exists\b/i.test(error.message)
  ) {
    return t("podcast:playlists.duplicateName");
  }

  return getMobileActionFailureFeedback(
    error,
    {
      titleDescriptor: describeMessage("podcast:playlists.notCreatedTitle"),
      messageDescriptor: describeMessage("podcast:playlists.notCreatedMessage"),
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
  const { t } = useI18n();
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
      setErrorMessage(getPlaylistCreationErrorMessage(error, t));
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
              {t("podcast:playlists.createTitle")}
            </Text>
            <Text className="mt-1 text-text-muted text-sm">
              {t("podcast:playlists.createDescription")}
            </Text>
          </View>
          <TouchableOpacity
            accessibilityLabel={t("podcast:playlists.closeEditor")}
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
