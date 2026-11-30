import { useLocalSearchParams, useRoute } from "expo-router";
import { parseReviewPodcastLocation } from "@lumoralingo/shared";
import { useAuthStore } from "@lumoralingo/store";
import {
  PodcastEpisodeReviewScreen,
  ReturnFromUnavailableClip,
} from "./PodcastEpisodeReviewScreen";

export default function PodcastClipReviewScreen() {
  const params = useLocalSearchParams();
  const { params: routeParams } = useRoute();
  const userId = useAuthStore((state) => state.user?.id);
  // Preserve escapes in the nested return path, including the # bucket.
  const route = parseReviewPodcastLocation({
    ...params,
    returnTo: (routeParams as Record<string, unknown> | undefined)?.returnTo,
  });
  if (route.invalid)
    return <ReturnFromUnavailableClip returnTo={route.returnTo} />;
  return (
    <PodcastEpisodeReviewScreen
      key={`${userId}:${route.episodeId}`}
      episodeId={route.episodeId}
      initialClipId={route.initialClipId}
      query={route.query}
      scope={route.scope}
      returnTo={route.returnTo}
    />
  );
}
