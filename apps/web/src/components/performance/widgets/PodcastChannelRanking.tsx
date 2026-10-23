import { useState, type CSSProperties } from "react";
import { useStatsEntrance } from "../useStatsEntrance";
import "../statsMotion.css";
import { Radio } from "lucide-react";
import { buildPodcastFeedArtworkPath } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";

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
  visitKey?: string;
}

function PodcastChannelArtwork({
  channel,
  rank,
}: {
  channel: PodcastChannelEntry;
  rank: number;
}) {
  const { formatter, t } = useI18n();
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
            : t("learning:performance.podcast.coverUnavailable", {
                title: channel.title,
              })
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
        aria-label={t("learning:performance.podcast.rank", {
          rank: formatter.formatNumber(rank),
        })}
        className="absolute bottom-1 right-1 z-10 inline-flex h-5 w-5 items-center justify-center rounded-full bg-surface-inverse/75 text-[9px] font-mono font-bold text-text-inverse shadow-sm"
        data-testid={`podcast-ranking-badge-${channel.feed_id}`}
      >
        {formatter.formatNumber(rank)}
      </span>
    </div>
  );
}

const PodcastChannelRanking = ({
  channels,
  visitKey,
}: PodcastChannelRankingProps) => {
  const { formatter, t } = useI18n();
  const { ref, entered, reducedMotion } = useStatsEntrance(
    visitKey,
    channels.length > 0,
  );

  if (!channels || channels.length === 0) {
    return (
      <div className="text-text-muted font-mono text-sm italic">
        {t("learning:performance.podcast.noData")}
      </div>
    );
  }

  const sortedChannels = [...channels].sort(
    (left, right) => right.total_seconds - left.total_seconds,
  );
  const maxSeconds = Math.max(
    ...sortedChannels.map((item) => item.total_seconds),
    1,
  );
  const totalSeconds = sortedChannels.reduce(
    (sum, item) => sum + Math.max(0, item.total_seconds),
    0,
  );

  return (
    <div ref={ref}>
      <div
        className="flex items-center justify-between border-b border-border-subtle px-1.5 pb-2.5"
        data-testid="podcast-ranking-summary"
      >
        <span className="text-[11px] font-mono uppercase tracking-[0.18em] text-text-muted">
          {t("learning:performance.podcast.topChannels")}
        </span>
        <span className="text-xs font-mono font-bold text-data-studyTime-podcast">
          {t("learning:performance.podcast.total", {
            duration: formatter.formatDuration(totalSeconds, {
              maxUnits: 2,
              unitDisplay: "narrow",
            }),
          })}
        </span>
      </div>

      <ol
        aria-label={t("learning:performance.podcast.rankingA11y")}
        className={
          !visitKey || reducedMotion
            ? undefined
            : entered
              ? "stats-ranking-entered"
              : "stats-ranking-pending"
        }
      >
        {sortedChannels.map((channel, index) => {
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
              style={
                {
                  "--stats-row-delay": `${index * Math.min(80, 800 / Math.max(1, sortedChannels.length - 1))}ms`,
                } as CSSProperties
              }
              className={`relative flex min-h-20 items-start gap-2.5 border-b px-1.5 py-2 transition-colors sm:items-center sm:gap-3.5 ${PODCAST_EPISODE_IDLE_CARD_CLASS}`}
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
                      {formatter.formatDuration(channelSeconds, {
                        maxUnits: 2,
                        unitDisplay: "narrow",
                      })}
                    </span>
                    <span className="truncate text-[10px] font-mono text-text-muted">
                      {t("learning:performance.podcast.percentOfTotal", {
                        percent: formatter.formatNumber(percent / 100, {
                          style: "percent",
                          minimumFractionDigits: 1,
                          maximumFractionDigits: 1,
                        }),
                      })}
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
