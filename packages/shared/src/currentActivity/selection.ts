import type {
  ActivitySnapshotV1,
  HubActivitySourceV1,
  RegisteredActivitySourceV1,
  RouteActivityState,
} from "./types";

function sourceTime(source: RegisteredActivitySourceV1): number {
  const value = Date.parse(source.contribution.updatedAt || source.updatedAt);
  return Number.isFinite(value) ? value : 0;
}

export function compareActivitySources(
  left: RegisteredActivitySourceV1,
  right: RegisteredActivitySourceV1,
): number {
  const priority = right.contribution.priority - left.contribution.priority;
  if (priority !== 0) return priority;
  const time = sourceTime(right) - sourceTime(left);
  if (time !== 0) return time;
  return left.ownerId < right.ownerId
    ? -1
    : left.ownerId > right.ownerId
      ? 1
      : 0;
}

function best(
  sources: RegisteredActivitySourceV1[],
  predicate: (source: RegisteredActivitySourceV1) => boolean,
): RegisteredActivitySourceV1 | undefined {
  return sources.filter(predicate).sort(compareActivitySources)[0];
}

function isPodcastPlaying(source: RegisteredActivitySourceV1): boolean {
  const state = source.contribution.state;
  return Boolean(
    state?.type === "podcast_playback" && state.playback.isPlaying,
  );
}

export function selectPrimaryActivitySource<
  T extends RegisteredActivitySourceV1,
>(sources: T[]): T | undefined {
  const eligible = sources
    .filter((source) => source.contribution.state?.type !== "route")
    .filter((source) => source.attention !== "stale");
  const foreground = eligible.filter(
    (source) => source.contribution.state?.type !== "podcast_playback",
  );

  return (
    (best(
      foreground,
      (source) => source.role === "primary" && source.attention === "focused",
    ) as T | undefined) ??
    (best(
      foreground,
      (source) => source.role === "primary" && source.attention === "visible",
    ) as T | undefined) ??
    (best(foreground, (source) => source.role === "primary") as
      T | undefined) ??
    (best(
      eligible,
      (source) =>
        source.contribution.state?.type === "podcast_playback" &&
        source.role === "primary" &&
        (source.attention === "focused" || source.attention === "visible"),
    ) as T | undefined) ??
    (best(eligible, isPodcastPlaying) as T | undefined)
  );
}

export function selectRouteActivityState(
  sources: RegisteredActivitySourceV1[],
): RouteActivityState | undefined {
  const route = best(
    sources,
    (source) => source.contribution.state?.type === "route",
  );
  return route?.contribution.state?.type === "route"
    ? route.contribution.state
    : undefined;
}

export function selectCompanionActivitySources<
  T extends RegisteredActivitySourceV1,
>(sources: T[], primary: T | undefined, limit: number): T[] {
  // Ambient sources provide route/coverage fallback and diagnostics. They do
  // not represent concurrent user activity and must never appear as a
  // user-visible companion beside the detailed primary source.
  return sources
    .filter((source) => source !== primary)
    .filter((source) => source.attention !== "stale")
    .filter((source) => source.contribution.state?.type !== "route")
    .filter((source) => source.role !== "ambient")
    .filter((source) => {
      if (source.contribution.state?.type === "podcast_playback") {
        return Boolean(source.contribution.state.currentEpisode);
      }
      return source.role === "companion" || source.attention !== "background";
    })
    .sort(compareActivitySources)
    .slice(0, limit);
}

interface SnapshotProvenance {
  producerId?: string;
  producerInstanceId?: string;
}

export function toActivitySnapshot(
  source: RegisteredActivitySourceV1 | HubActivitySourceV1,
  provenance: SnapshotProvenance = {},
): ActivitySnapshotV1 {
  const hubSource = source as Partial<HubActivitySourceV1>;
  return {
    domain: source.contribution.domain,
    activity: source.contribution.activity,
    title: source.contribution.title,
    source: {
      producerId:
        provenance.producerId ?? hubSource.producerId ?? "local-runtime",
      producerInstanceId:
        provenance.producerInstanceId ?? hubSource.producerInstanceId,
      sourceId: source.ownerId,
      platform: source.contribution.platform,
      role: source.role,
      attention: source.attention,
    },
    resource: source.contribution.resource,
    state: source.contribution.state,
    updatedAt: source.contribution.updatedAt,
  };
}
