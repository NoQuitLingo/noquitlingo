import { useContext } from "react";
import {
  I18nManager,
  Platform,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import {
  ChromeFontScale,
  LayoutText as Text,
} from "../../components/ui/ChromeText";
import { useI18n } from "@noquitlingo/i18n/react";
import { useBoundedViewport } from "../../lib/mobileWindowInsets";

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
  const fontScale = useContext(ChromeFontScale);
  const bounded = useBoundedViewport();
  const constrained = bounded || fontScale > 1.3;
  const inputSize = 14 * Math.min(fontScale, 2);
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
        allowFontScaling={!constrained || Platform.OS !== "ios"}
        maxFontSizeMultiplier={2}
        style={[
          STYLE_BORDER_DEFAULT,
          {
            // A focused iOS field can report its old intrinsic height until
            // the next width change, leaving the submit button below its
            // scroll pane. Commit the line box and padding with the glyphs.
            ...(constrained &&
              Platform.OS === "ios" && {
                fontSize: inputSize,
                height: Math.max(44, Math.ceil(inputSize * 1.25) + 24),
              }),
            textAlign: I18nManager.isRTL ? "right" : "auto",
          },
        ]}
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
        style={[
          trimmedName && !isSaving ? STYLE_TINT_PRIMARY : STYLE_BORDER_DEFAULT,
          constrained && { minHeight: 44, justifyContent: "center" },
        ]}
      >
        <Text
          className="text-action-primary-bg text-xs font-bold uppercase tracking-widest"
          style={constrained && { fontSize: 11, lineHeight: 14 }}
          maxFontSizeMultiplier={1.8}
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.75}
        >
          {isSaving ? resolvedSavingLabel : resolvedSubmitLabel}
        </Text>
      </TouchableOpacity>
    </View>
  );
}
