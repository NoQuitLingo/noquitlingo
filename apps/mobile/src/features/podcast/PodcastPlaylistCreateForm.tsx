import { Text, TextInput, TouchableOpacity, View } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";

import { usePodcastStyles } from "../../components/podcast/podcastStyles";

import { useMobileTheme } from "../../theme/mobileThemeContext";
interface PodcastPlaylistCreateFormProps {
  name: string;
  onNameChange: (name: string) => void;
  onSubmit: (name: string) => void;
  isSaving?: boolean;
  submitLabel?: string;
  savingLabel?: string;
  errorMessage?: string | null;
  inputTestID?: string;
  buttonTestID?: string;
}

export function PodcastPlaylistCreateForm({
  name,
  onNameChange,
  onSubmit,
  isSaving = false,
  submitLabel,
  savingLabel,
  errorMessage,
  inputTestID = "playlist-name-input",
  buttonTestID = "playlist-create-button",
}: PodcastPlaylistCreateFormProps) {
  const { STYLE_BORDER_DEFAULT, STYLE_TINT_PRIMARY } = usePodcastStyles();
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const resolvedSubmitLabel =
    submitLabel ?? t("podcast:playlists.createAction");
  const resolvedSavingLabel = savingLabel ?? t("podcast:playlists.creating");
  const trimmedName = name.trim();
  const handleSubmit = () => {
    if (!trimmedName || isSaving) return;
    onSubmit(trimmedName);
  };

  return (
    <View className="gap-2">
      <TextInput
        testID={inputTestID}
        accessibilityLabel={t("podcast:playlists.playlistName")}
        accessibilityHint={t("podcast:playlists.playlistNameHint")}
        accessibilityState={{ disabled: isSaving }}
        value={name}
        onChangeText={onNameChange}
        editable={!isSaving}
        className="rounded-2xl border bg-surface-canvas px-4 py-3 text-text-primary"
        style={STYLE_BORDER_DEFAULT}
        placeholder={t("podcast:playlists.playlistName")}
        placeholderTextColor={colors.text.muted}
        returnKeyType="done"
        onSubmitEditing={handleSubmit}
      />
      {errorMessage ? (
        <Text
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="text-xs text-action-destructive-bg"
        >
          {errorMessage}
        </Text>
      ) : null}
      <TouchableOpacity
        testID={buttonTestID}
        accessibilityRole="button"
        accessibilityState={{
          busy: isSaving,
          disabled: !trimmedName || isSaving,
        }}
        disabled={!trimmedName || isSaving}
        onPress={handleSubmit}
        className="items-center rounded-2xl border px-4 py-3"
        style={
          trimmedName && !isSaving ? STYLE_TINT_PRIMARY : STYLE_BORDER_DEFAULT
        }
      >
        <Text className="text-action-primary-bg text-xs font-bold uppercase tracking-widest">
          {isSaving ? resolvedSavingLabel : resolvedSubmitLabel}
        </Text>
      </TouchableOpacity>
    </View>
  );
}
