import React from "react";
import { Modal, Text, TouchableOpacity, View } from "react-native";
import { Download, ListPlus, MoreHorizontal, X } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";

import { usePodcastStyles } from "../../components/podcast/podcastStyles";
import { rgbaToken } from "../../styles/tokens";
import { useMobileTheme } from "../../theme/mobileThemeContext";

interface PodcastPlayerMoreActionsModalProps {
  visible: boolean;
  downloadLabel: string;
  onClose: () => void;
  onDownload: () => void;
  onAddToPlaylist: () => void;
}

export function PodcastPlayerMoreActionsModal({
  visible,
  downloadLabel,
  onClose,
  onDownload,
  onAddToPlaylist,
}: PodcastPlayerMoreActionsModalProps) {
  const { STYLE_PLAYER_FLOATING_SURFACE, STYLE_BORDER_DEFAULT } =
    usePodcastStyles();
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const handleDownload = () => {
    onClose();
    onDownload();
  };

  const handleAddToPlaylist = () => {
    onClose();
    onAddToPlaylist();
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <View
        accessibilityViewIsModal
        className="flex-1 justify-end px-4 pb-6"
        style={{
          backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.55),
        }}
      >
        <View
          className="rounded-3xl border bg-surface-card p-4"
          style={STYLE_PLAYER_FLOATING_SURFACE}
        >
          <View className="mb-4 flex-row items-start justify-between gap-3">
            <View className="flex-1">
              <Text
                accessibilityRole="header"
                className="text-text-primary text-lg font-bold"
              >
                {t("podcast:player.moreActions.title")}
              </Text>
              <Text className="mt-1 text-text-muted text-sm leading-5">
                {t("podcast:player.moreActions.description")}
              </Text>
            </View>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={t("podcast:player.moreActions.close")}
              onPress={onClose}
              className="h-9 w-9 items-center justify-center rounded-full bg-surface-canvas"
            >
              <X size={18} color={colors.text.muted} />
            </TouchableOpacity>
          </View>

          <View className="gap-2">
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={downloadLabel}
              onPress={handleDownload}
              className="flex-row items-center rounded-2xl border bg-surface-canvas px-3 py-3"
              style={STYLE_BORDER_DEFAULT}
            >
              <Download size={18} color={colors.text.primary} />
              <View className="ml-3 flex-1">
                <Text className="text-text-primary text-sm font-semibold">
                  {downloadLabel}
                </Text>
                <Text className="text-text-muted mt-0.5 text-xs">
                  {t("podcast:player.moreActions.offlineDescription")}
                </Text>
              </View>
            </TouchableOpacity>

            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={t("podcast:player.moreActions.playlist")}
              onPress={handleAddToPlaylist}
              className="flex-row items-center rounded-2xl border bg-surface-canvas px-3 py-3"
              style={STYLE_BORDER_DEFAULT}
            >
              <ListPlus size={18} color={colors.text.primary} />
              <View className="ml-3 flex-1">
                <Text className="text-text-primary text-sm font-semibold">
                  {t("podcast:player.moreActions.playlist")}
                </Text>
                <Text className="text-text-muted mt-0.5 text-xs">
                  {t("podcast:player.moreActions.playlistDescription")}
                </Text>
              </View>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

export { MoreHorizontal as PodcastPlayerMoreActionsIcon };
