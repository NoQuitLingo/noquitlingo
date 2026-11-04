import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { PodcastPlayerMoreActionsModal } from "../../features/podcast/PodcastPlayerMoreActionsModal";

const meta = {
  title: "Components/Mobile/Podcast More Actions Modal",
};

export default meta;

function MoreActionsFixture({ downloadLabel }: { downloadLabel: string }) {
  const [visible, setVisible] = useState(true);
  const [selection, setSelection] = useState<string | null>(null);

  const reopen = () => {
    setSelection(null);
    setVisible(true);
  };

  return (
    <View className="gap-3">
      {visible ? (
        <PodcastPlayerMoreActionsModal
          visible
          downloadLabel={downloadLabel}
          onClose={() => setVisible(false)}
          onDownload={() => {
            setSelection(downloadLabel);
            setVisible(false);
          }}
          onAddToPlaylist={() => {
            setSelection("Add to playlist");
            setVisible(false);
          }}
        />
      ) : null}
      {!visible ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Reopen more actions"
          className="self-start rounded-xl bg-action-primary-bg px-4 py-3"
          onPress={reopen}
          testID="more-actions-reopen"
        >
          <Text className="text-text-inverse text-sm font-semibold">
            Reopen more actions
          </Text>
        </Pressable>
      ) : null}
      {selection ? (
        <Text
          className="text-text-secondary text-sm"
          testID="more-actions-result"
        >
          Preview selected: {selection}
        </Text>
      ) : null}
    </View>
  );
}

const moreActionsStory = (downloadLabel: string) => ({
  parameters: { theme: "light" },
  render: () => <MoreActionsFixture downloadLabel={downloadLabel} />,
});

export const SaveEpisode = moreActionsStory("Download episode");
export const RemoveDownloadedEpisode = moreActionsStory("Remove download");
export const LongDownloadLabel = moreActionsStory(
  "Remove downloaded audio and transcript from this device",
);

export const SaveEpisodeDark = {
  ...SaveEpisode,
  parameters: { theme: "dark" },
};
export const RemoveDownloadedEpisodeDark = {
  ...RemoveDownloadedEpisode,
  parameters: { theme: "dark" },
};
export const LongDownloadLabelDark = {
  ...LongDownloadLabel,
  parameters: { theme: "dark" },
};
