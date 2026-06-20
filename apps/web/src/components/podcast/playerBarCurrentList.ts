import type {
  PodcastCurrentListItem,
  PodcastCurrentListResponse,
} from "../../api/podcast";

export function getCurrentPodcastListItems(
  list: PodcastCurrentListResponse | null,
): PodcastCurrentListItem[] {
  if (!list) return [];
  return list.items?.length ? list.items : [list.current_episode, ...list.upcoming];
}
