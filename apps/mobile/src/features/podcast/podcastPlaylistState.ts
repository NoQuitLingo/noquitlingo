import type { PodcastPlaylist } from "../../utils/podcastPlaylists";

function isSamePlaylist(
  left: PodcastPlaylist,
  right: PodcastPlaylist,
): boolean {
  return (
    left.id === right.id &&
    left.name === right.name &&
    left.createdAt === right.createdAt &&
    left.updatedAt === right.updatedAt &&
    left.isDefault === right.isDefault &&
    left.items.length === right.items.length &&
    left.items.every(
      (item, index) =>
        item.episodeId === right.items[index]?.episodeId &&
        item.addedAt === right.items[index]?.addedAt,
    )
  );
}

/** Keep two-column FlatList row keys stable instead of re-sorting after each edit. */
export function reconcilePodcastPlaylists(
  current: PodcastPlaylist[],
  incoming: PodcastPlaylist[],
): PodcastPlaylist[] {
  const remaining = new Map(
    incoming.map((playlist) => [playlist.id, playlist]),
  );
  const next: PodcastPlaylist[] = [];

  for (const playlist of current) {
    const updated = remaining.get(playlist.id);
    if (!updated) continue;
    remaining.delete(playlist.id);
    next.push(isSamePlaylist(playlist, updated) ? playlist : updated);
  }
  next.push(...remaining.values());

  return next.length === current.length &&
    next.every((playlist, index) => playlist === current[index])
    ? current
    : next;
}

export function upsertPodcastPlaylist(
  current: PodcastPlaylist[],
  updated: PodcastPlaylist,
): PodcastPlaylist[] {
  const existing = current.find((playlist) => playlist.id === updated.id);
  if (!existing) return [...current, updated];
  if (isSamePlaylist(existing, updated)) return current;
  return current.map((playlist) =>
    playlist.id === updated.id ? updated : playlist,
  );
}
