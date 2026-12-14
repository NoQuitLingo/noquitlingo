import { CheckCheck } from "lucide-react";
import { useI18n } from "@lumoralingo/i18n/react";

import {
  PODCAST_EPISODE_ACTION_BUTTON_CLASS,
  PODCAST_EPISODE_ACTION_ICON_CLASS,
} from "./podcastEpisodeListStyles";

/** P07: downloaded audio is a double check, not the offline/navigation cloud. */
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
      <CheckCheck
        aria-hidden="true"
        className={PODCAST_EPISODE_ACTION_ICON_CLASS}
      />
    </button>
  );
}
