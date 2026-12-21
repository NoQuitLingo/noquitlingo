import { Icon } from "lucide-react";
import { PODCAST_DOWNLOADED_ICON } from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";

import {
  PODCAST_EPISODE_ACTION_BUTTON_CLASS,
  PODCAST_EPISODE_ACTION_ICON_CLASS,
} from "./podcastEpisodeListStyles";

export function PodcastDownloadedIcon({
  className = PODCAST_EPISODE_ACTION_ICON_CLASS,
}: {
  className?: string;
}) {
  return (
    <Icon
      icon={PODCAST_DOWNLOADED_ICON}
      aria-hidden="true"
      className={className}
    />
  );
}

export function PodcastDownloadedButton({ onClick }: { onClick: () => void }) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      title={t("podcast:feed.download.downloadedRemove")}
      className={`${PODCAST_EPISODE_ACTION_BUTTON_CLASS} text-status-success-fg hover:border-status-success-fg/30 hover:bg-status-success-fg/10`}
    >
      <PodcastDownloadedIcon />
    </button>
  );
}
