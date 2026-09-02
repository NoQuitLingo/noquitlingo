import { Text, TextInput, TouchableOpacity, View } from "react-native";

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
  submitLabel = "Create",
  savingLabel = "Creating…",
  errorMessage,
  inputTestID = "playlist-name-input",
  buttonTestID = "playlist-create-button",
}: PodcastPlaylistCreateFormProps) {
  const { STYLE_BORDER_DEFAULT, STYLE_TINT_PRIMARY } = usePodcastStyles();
  const { colors } = useMobileTheme();
  const trimmedName = name.trim();
  const handleSubmit = () => {
    if (!trimmedName || isSaving) return;
    onSubmit(trimmedName);
  };

  return (
    <View className="gap-2">
      <TextInput
        testID={inputTestID}
        accessibilityLabel="Playlist name"
        accessibilityHint="Enter a name for this playlist"
        accessibilityState={{ disabled: isSaving }}
        value={name}
        onChangeText={onNameChange}
        editable={!isSaving}
        className="rounded-2xl border bg-surface-canvas px-4 py-3 text-text-primary"
        style={STYLE_BORDER_DEFAULT}
        placeholder="Playlist name"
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
          {isSaving ? savingLabel : submitLabel}
        </Text>
      </TouchableOpacity>
    </View>
  );
}
