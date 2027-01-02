import {
  podcastApi,
  runWithRequestDeadline,
  type PodcastEpisode,
} from "@noquitlingo/api";
import { CacheReadError } from "../../clientCache/errors";
import { cacheSafeResourceUrl } from "../../clientCache/resources/navigation";
import { localScope } from "../validation";
import { LocalDataError } from "../contracts";
import { getLocalDataRuntime } from "../runtime";
import { readPodcastLibraryEpisodes } from "./podcastEpisodes";
import {
  podcastEpisodeLocalResource,
  type SavedPodcastEpisode,
} from "./podcast";

export type PodcastPosition = {
  position_seconds?: number;
  position_updated_at_ms?: number | null;
  is_finished?: boolean;
  duration_seconds?: number;
};

function observationTime(position: PodcastPosition) {
  const { position_updated_at_ms: time, position_seconds: seconds } = position;
  return time &&
    Number.isFinite(time) &&
    time > 0 &&
    seconds != null &&
    Number.isFinite(seconds) &&
    seconds >= 0
    ? time
    : 0;
}

export function observedPodcastPosition(position?: PodcastPosition) {
  return position && observationTime(position) ? position : undefined;
}

/** Once opted in, a gateway/capability failure is not consent to contact a
 * publisher. Local bytes are resolved before this network-only decision. */
export async function requirePodcastPlaybackRelay(
  optedIn: boolean,
  isAllowed: () => Promise<boolean>,
  localOnly = false,
) {
  if (!optedIn) return false;
  if (localOnly || !(await isAllowed()))
    throw new Error("Podcast audio relay unavailable");
  return true;
}

/** Compare observations, not distances or response times. A completion survives
 * a rewind. Untimed device cursors are a fallback, never fresher than a timestamp. */
export function withPodcastPosition<T extends PodcastPosition>(
  episode: T,
  observation?: PodcastPosition | null,
): T & PodcastPosition {
  const seconds = observation?.position_seconds;
  if (
    !observation ||
    seconds == null ||
    !Number.isFinite(seconds) ||
    seconds < 0
  )
    return episode;
  const finished = Boolean(episode.is_finished || observation.is_finished);
  const time = observationTime(observation);
  const previous = observationTime(episode);
  if (previous && previous >= time)
    return finished && !episode.is_finished
      ? { ...episode, is_finished: true }
      : episode;
  const duration = observation.duration_seconds || episode.duration_seconds;
  return {
    ...episode,
    ...(observation.duration_seconds
      ? { duration_seconds: observation.duration_seconds }
      : {}),
    position_seconds:
      !finished && duration && duration > 0 && seconds >= duration
        ? 0
        : seconds,
    ...(time ? { position_updated_at_ms: time } : {}),
    is_finished: finished,
  };
}

/** Prefer a decoder duration when available. A finished episode can be mid-replay. */
export function isPodcastResumePositionAtEnd(
  seconds: number,
  duration: number,
) {
  return (
    Number.isFinite(seconds) &&
    seconds > 0 &&
    Number.isFinite(duration) &&
    duration > 0 &&
    seconds >= duration - 1
  );
}

export function podcastResumeSeconds(
  position: PodcastPosition & { current_position?: number },
  duration = position.duration_seconds ?? 0,
  mode: "normal" | "intensive" = "normal",
) {
  const seconds = position.position_seconds ?? position.current_position ?? 0;
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  if (
    (position.is_finished || mode === "intensive") &&
    isPodcastResumePositionAtEnd(seconds, duration)
  )
    return 0;
  return duration > 0 && seconds >= duration ? 0 : seconds;
}

// Only stable publisher URLs are reusable without revalidation. Leave IPs,
// internal names, backend URLs and opaque/signed queries to the live owner.
function isReusablePublisherUrl(raw: string, scope: string) {
  try {
    if (
      typeof raw !== "string" ||
      !/^https:\/\//i.test(raw) ||
      !cacheSafeResourceUrl(raw)
    )
      return false;
    const [backend] = JSON.parse(localScope(scope)) as [string, string];
    const url = new URL(raw);
    const host = url.hostname.toLowerCase();
    if (
      url.hash ||
      host === new URL(backend).hostname.toLowerCase() ||
      !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host) ||
      /\.(?:localhost|local|internal|lan|home|arpa)$/.test(host)
    )
      return false;
    for (const key of url.searchParams.keys()) {
      if (!/^(?:updated|v|version|rss|source|download|utm_[a-z]+)$/i.test(key))
        return false;
    }
    return true;
  } catch {
    return false;
  }
}

type PlaybackMetadata = PodcastPosition & { id: number; audio_url: string };

/** Only for a scoped playlist read. Never seed an audio engine with a
 * disposable address or untimed display progress from the playlist. */
export function savedPodcastQueueEpisode<T extends PlaybackMetadata>(
  episode: T,
  scope: string | null,
): T {
  return {
    ...episode,
    audio_url:
      scope && isReusablePublisherUrl(episode.audio_url, scope)
        ? episode.audio_url
        : "",
    ...(!observedPodcastPosition(episode)
      ? { position_seconds: 0, is_finished: false }
      : {}),
  };
}

/** A playlist is ordered. A partially stored batch must not turn "from top"
 * into "first row available", or skip a missing successor. The player can
 * still open the requested ID through its file/live owner without a batch. */
export async function readSavedPodcastPlaylist(
  episodeIds: number[],
  scope: string | null,
) {
  const runtime = getLocalDataRuntime();
  if (!scope || runtime?.getAdmission()?.scope !== scope) return [];
  try {
    const { data } = await readPodcastLibraryEpisodes(episodeIds, {
      cacheOnly: true,
    });
    const byId = new Map(data.map((item) => [item.episode.id, item]));
    const queue = [];
    for (const id of episodeIds) {
      const item = byId.get(id);
      if (!item) break;
      queue.push({
        episode: savedPodcastQueueEpisode(item.episode, scope),
        feed: item.feed,
      });
    }
    return queue;
  } catch (error) {
    if (
      (error instanceof CacheReadError && error.code === "unavailable") ||
      (error instanceof LocalDataError && error.code === "storage-unavailable")
    )
      return [];
    throw error;
  }
}

type PlaybackOptions<T extends PlaybackMetadata> = {
  scope: string;
  proxyPlaybackEnabled: boolean;
  localOnly?: boolean;
  saved?: SavedPodcastEpisode;
  owned?: T;
};

/** Callers verify local bytes and account ownership. Only an admitted saved
 * record (never a rendered row) may supply a reusable publisher URL. */
export function selectSavedPodcastPlayback<T extends PlaybackMetadata>(
  episodeId: number,
  { scope, saved, owned, proxyPlaybackEnabled, localOnly }: PlaybackOptions<T>,
): T | PodcastEpisode | undefined {
  const record = saved?.id === episodeId ? saved : undefined;
  const preview = record?.preview;
  const observed =
    preview?.id === episodeId ? observedPodcastPosition(preview) : undefined;
  const direct =
    record &&
    !proxyPlaybackEnabled &&
    !localOnly &&
    isReusablePublisherUrl(record.audio_url, scope);
  if (owned?.id === episodeId) {
    // A local file can disappear before the engine opens it. Its old download
    // address is not authority to stream (or to bypass a requested relay).
    return withPodcastPosition(
      { ...owned, audio_url: direct ? record.audio_url : "" },
      observed,
    );
  }
  if (!record || !direct) return;
  const {
    preview: _preview,
    detail: _detail,
    transcript_available,
    ...metadata
  } = record;
  return withPodcastPosition(
    {
      ...metadata,
      transcript_status: transcript_available ? "completed" : "none",
      position_seconds: 0,
      is_finished: false,
    },
    observed,
  );
}

/** Continue and playlists may know only the ID. Never start synchronization
 * just to look for the same local record that backs the feed. */
export async function readSavedPodcastEpisode(
  episodeId: number,
  scope: string,
) {
  const runtime = getLocalDataRuntime();
  const admission = runtime?.getAdmission();
  if (!runtime || admission?.scope !== scope) return;
  try {
    const context = await runtime.context();
    if (context.scope !== scope || context.signal.aborted)
      throw new LocalDataError("retired");
    const { data } = await podcastEpisodeLocalResource(episodeId).read(context);
    if (
      context.signal.aborted ||
      runtime.getAdmission()?.scope !== scope ||
      runtime.getAdmission()?.epoch !== admission.epoch
    )
      throw new LocalDataError("retired");
    if (data?.id === episodeId) return data;
  } catch (error) {
    // Lack of a local catalog must not take away a verified file or live resolution.
    if (
      !(error instanceof LocalDataError) ||
      error.code !== "storage-unavailable"
    )
      throw error;
  }
}

/** Download and transcription require current metadata. Playback may instead
 * admit stored media; the player merges its own cursor at startup. */
export async function resolvePodcastReadEpisode<
  T extends PlaybackMetadata = PodcastEpisode,
>(
  episodeId: number,
  options: Omit<PlaybackOptions<T>, "owned"> & {
    intent: "play" | "fresh";
    readOwned?: () => Promise<T | undefined>;
    isCurrent: () => boolean;
    signal?: AbortSignal;
  },
): Promise<{ episode: T | PodcastEpisode; fresh: boolean }> {
  return runWithRequestDeadline(
    async (signal) => {
      const check = () => {
        if (signal.aborted || !options.isCurrent())
          throw Object.assign(new Error("Podcast action cancelled"), {
            name: "AbortError",
          });
      };
      check();
      if (!Number.isSafeInteger(episodeId) || episodeId <= 0 || !options.scope)
        throw new Error("Podcast episode is unavailable");
      if (options.intent === "play") {
        const owned = await options.readOwned?.();
        check();
        const saved =
          options.saved ??
          (await readSavedPodcastEpisode(episodeId, options.scope));
        check();
        const selected = selectSavedPodcastPlayback(episodeId, {
          ...options,
          owned,
          saved,
        });
        if (selected) return { episode: selected, fresh: false };
      }
      const live = await podcastApi.getEpisode(episodeId, { signal });
      check();
      if (live.id !== episodeId || !live.audio_url)
        throw new Error("Podcast action metadata is unavailable");
      return { episode: live, fresh: true };
    },
    15_000,
    options.signal,
  );
}
