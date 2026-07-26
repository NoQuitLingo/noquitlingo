import { useState } from "react";
import { Radio } from "lucide-react";
import { buildPodcastFeedArtworkPath } from "@lumoralingo/api";

import PodcastArtworkImage from "../../podcast/PodcastArtworkImage";
import {
  PODCAST_EPISODE_COVER_SIZE_CLASS,
  PODCAST_EPISODE_IDLE_CARD_CLASS,
} from "../../podcast/podcastEpisodeListStyles";
import { resolveBackendResourceUrl } from "../../../utils/mediaUrl";

interface PodcastChannelEntry {
  feed_id: number;
  title: string;
  image_url?: string | null;
  total_seconds: number;
  total_minutes: number;
}

interface PodcastChannelRankingProps {
  channels: PodcastChannelEntry[];
}

function PodcastChannelArtwork({
  channel,
  rank,
}: {
  channel: PodcastChannelEntry;
  rank: number;
}) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const hasArtwork = Boolean(channel.image_url?.trim());
  const artworkUrl = hasArtwork
    ? resolveBackendResourceUrl(buildPodcastFeedArtworkPath(channel.feed_id))
    : undefined;
  const activeArtworkUrl = failed ? undefined : artworkUrl;

  return (
    <div
      className={`relative shrink-0 overflow-hidden rounded-xl border border-border-default bg-surface-raised ${PODCAST_EPISODE_COVER_SIZE_CLASS}`}
      data-testid={`podcast-ranking-artwork-${channel.feed_id}`}
    >
      <div
        className="flex h-full w-full items-center justify-center"
        role={activeArtworkUrl ? undefined : "img"}
        aria-label={
          activeArtworkUrl
            ? undefined
            : `${channel.title} podcast cover unavailable`
        }
        aria-hidden={activeArtworkUrl ? true : undefined}
      >
        <Radio className="h-5 w-5 text-text-muted" aria-hidden="true" />
      </div>
      {activeArtworkUrl ? (
        <PodcastArtworkImage
          src={activeArtworkUrl}
          alt={channel.title}
          referrerPolicy="no-referrer"
          className={`absolute inset-0 h-full w-full object-cover transition-opacity ${loaded ? "opacity-100" : "opacity-0"}`}
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
        />
      ) : null}
      <span
        aria-label={`Rank ${rank}`}
        className="absolute bottom-1 right-1 z-10 inline-flex h-5 w-5 items-center justify-center rounded-full bg-surface-inverse/75 text-[9px] font-mono font-bold text-text-inverse shadow-sm"
        data-testid={`podcast-ranking-badge-${channel.feed_id}`}
      >
        {rank}
      </span>
    </div>
  );
}

function formatDuration(seconds: number): string {
  const safeSeconds = Math.max(0, Math.round(seconds));
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);

  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  if (minutes === 0 && safeSeconds > 0) {
    return `${safeSeconds}s`;
  }
  return `${minutes}m`;
}

const PodcastChannelRanking = ({ channels }: PodcastChannelRankingProps) => {
  if (!channels || channels.length === 0) {
    return (
      <div className="text-text-muted font-mono text-sm italic">
        {">>"} NO_PODCAST_LISTENING_DATA
      </div>
    );
  }

  const maxSeconds = Math.max(...channels.map((item) => item.total_seconds), 1);
  const totalSeconds = channels.reduce(
    (sum, item) => sum + Math.max(0, item.total_seconds),
    0,
  );

  return (
    <div>
      <div
        className="flex items-center justify-between border-b border-border-subtle px-1.5 pb-2.5"
        data-testid="podcast-ranking-summary"
      >
        <span className="text-[11px] font-mono uppercase tracking-[0.18em] text-text-muted">
          Top Channels
        </span>
        <span className="text-xs font-mono font-bold text-data-studyTime-podcast">
          {formatDuration(totalSeconds)} total
        </span>
      </div>

      <ol aria-label="Podcast channel ranking" className="space-y-2 pt-2">
        {channels.map((channel, index) => {
          const channelSeconds = Math.max(0, channel.total_seconds);
          const relativeSeconds = channelSeconds / maxSeconds;
          const barWidth = Math.max(
            Math.sqrt(relativeSeconds) * 100,
            channelSeconds > 0 ? 3 : 0,
          );
          const percent =
            totalSeconds > 0 ? (channelSeconds / totalSeconds) * 100 : 0;

          return (
            <li
              key={channel.feed_id}
              className={`relative flex min-h-20 items-start gap-2.5 overflow-hidden rounded-xl border p-3 transition-colors sm:items-center sm:gap-3.5 sm:rounded-lg ${PODCAST_EPISODE_IDLE_CARD_CLASS}`}
              data-testid={`podcast-ranking-row-${channel.feed_id}`}
            >
              <PodcastChannelArtwork channel={channel} rank={index + 1} />

              <div className="flex min-h-12 min-w-0 flex-1 self-stretch flex-col justify-between py-0.5 sm:min-h-14">
                <p className="line-clamp-2 text-sm font-medium leading-snug text-text-primary sm:text-base">
                  {channel.title}
                </p>

                <div className="mt-2">
                  <div className="flex items-center justify-between gap-3">
                    <span className="shrink-0 text-xs font-mono font-bold text-data-studyTime-podcast">
                      {formatDuration(channelSeconds)}
                    </span>
                    <span className="truncate text-[10px] font-mono text-text-muted">
                      {percent.toFixed(1)}% of total
                    </span>
                  </div>

                  <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-surface-raised">
                    <div
                      className="h-full rounded-full bg-data-studyTime-podcast transition-[width] duration-500"
                      style={{ width: `${barWidth}%` }}
                    />
                  </div>
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
};

export default PodcastChannelRanking;
