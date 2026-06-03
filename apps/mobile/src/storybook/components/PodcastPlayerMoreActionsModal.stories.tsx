import { PodcastPlayerMoreActionsModal } from "../../features/podcast/PodcastPlayerMoreActionsModal";

const meta = {
  title: "Components/Mobile/Podcast More Actions Modal",
};

export default meta;

const noop = () => {};

export const SaveEpisode = {
  render: () => (
    <PodcastPlayerMoreActionsModal
      visible
      downloadLabel="Download episode"
      onClose={noop}
      onDownload={noop}
      onAddToPlaylist={noop}
    />
  ),
};

export const RemoveDownloadedEpisode = {
  render: () => (
    <PodcastPlayerMoreActionsModal
      visible
      downloadLabel="Remove download"
      onClose={noop}
      onDownload={noop}
      onAddToPlaylist={noop}
    />
  ),
};

export const LongDownloadLabel = {
  render: () => (
    <PodcastPlayerMoreActionsModal
      visible
      downloadLabel="Remove downloaded audio and transcript from this device"
      onClose={noop}
      onDownload={noop}
      onAddToPlaylist={noop}
    />
  ),
};
