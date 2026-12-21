import { useEffect, useState } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import { authService, podcastApi, type PodcastEpisode } from "@lumoralingo/api";
import { isLabAudioUrl } from "./lesson";

const pageSize = 24;
const recent = "recent";
const saved = "saved";
type EpisodeChoice = {
  id: number;
  title: string;
  show: string;
  minutes?: number | null;
};
const option = (e: PodcastEpisode, show: string): EpisodeChoice[] => {
  if (e.transcript_status !== "completed" || !isLabAudioUrl(e.audio_url))
    return [];
  const minutes =
    e.duration_seconds && Math.max(1, Math.round(e.duration_seconds / 60));
  return [
    {
      id: e.id,
      title: e.title,
      show,
      minutes,
    },
  ];
};

// Browse account-owned lists one page at a time. Never fetch a transcript or probe media to build the menu.
async function listPage(source: string, offset: number, signal: AbortSignal) {
  if (source === recent) {
    const current = authService.captureRuntimeGuard();
    const items = await podcastApi.getRecentlyPlayed();
    if (signal.aborted || !current() || !items.length)
      return { choices: [], more: false };
    // Recently played omits transcript status. One metadata batch, not one player request per episode.
    const details = await podcastApi.getEpisodesBatch(
      items.map((i) => i.episode.id),
      { signal },
    );
    const byId = new Map(details.map((i) => [i.episode.id, i.episode]));
    return {
      choices: items.flatMap(({ episode, feed }) => {
        const item = byId.get(episode.id);
        return item ? option(item, feed.title) : [];
      }),
      more: false,
    };
  }
  if (source === saved) {
    const items = await podcastApi.getFavorites(pageSize, offset);
    return {
      choices: items.flatMap((i) => option(i.episode, i.feed.title)),
      more: items.length === pageSize,
    };
  }
  const page = await podcastApi.getFeed(
    Number(source),
    pageSize,
    offset,
    "",
    "all",
    { signal },
  );
  return {
    choices: page.is_subscribed
      ? page.episodes.flatMap((e) => option(e, page.feed.title))
      : [],
    more: page.is_subscribed && offset + pageSize < page.total_episodes,
  };
}

export function useLabEpisodes() {
  const { t, formatter } = useI18n();
  const [source, setSource] = useState(recent);
  const [offset, setOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [shows, setShows] = useState<{ value: string; label: string }[]>([]);
  const [showsFailed, setShowsFailed] = useState(false);
  const [page, setPage] = useState<{
    key: string;
    choices: EpisodeChoice[];
    more: boolean;
    failed?: boolean;
  }>();
  const key = `${source}:${offset}:${attempt}`;
  useEffect(() => {
    let mounted = true;
    const current = authService.captureRuntimeGuard();
    podcastApi
      .getSubscriptions()
      .then((feeds) => {
        if (mounted && current()) {
          setShows(feeds.map((f) => ({ value: String(f.id), label: f.title })));
          setShowsFailed(false);
        }
      })
      .catch(() => {
        if (mounted && current()) setShowsFailed(true);
      });
    return () => {
      mounted = false;
    };
  }, [attempt]);
  useEffect(() => {
    const abort = new AbortController(),
      current = authService.captureRuntimeGuard();
    listPage(source, offset, abort.signal)
      .then((result) => {
        if (!abort.signal.aborted && current()) setPage({ key, ...result });
      })
      .catch(() => {
        if (!abort.signal.aborted && current())
          setPage({ key, choices: [], more: false, failed: true });
      });
    return () => abort.abort();
  }, [key, source, offset]);
  const visible = page?.key === key ? page : undefined;
  const message = !visible
    ? t("common:status.loading")
    : visible.failed
      ? t("settings:liveAssistant.lab.listFailed")
      : visible.choices.length
        ? ""
        : visible.more || offset
          ? t("settings:liveAssistant.lab.emptyPage")
          : t("settings:liveAssistant.lab.emptyList");
  return {
    source,
    sources: [
      { value: recent, label: t("settings:liveAssistant.lab.recent") },
      { value: saved, label: t("settings:liveAssistant.lab.saved") },
      ...shows,
    ],
    selectSource(s: string) {
      setSource(s);
      setOffset(0);
    },
    choices: (visible?.choices ?? []).map(({ id, title, show, minutes }) => ({
      id,
      title,
      subtitle: minutes
        ? `${show} · ${formatter.formatDuration(minutes * 60, { smallestUnit: "minute" })}`
        : show,
    })),
    message,
    showsFailed,
    failed: visible?.failed,
    previous: offset > 0,
    more: !!visible?.more,
    back: () => setOffset(Math.max(0, offset - pageSize)),
    next: () => setOffset(offset + pageSize),
    refresh: () => setAttempt((n) => n + 1),
  };
}
