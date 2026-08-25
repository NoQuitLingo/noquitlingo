import {
  createPodcastPlaybackActivityContribution,
  type CreatePodcastPlaybackActivityContributionInput,
} from "@lumoralingo/shared/current-activity";

import { getActivityPlatform } from "./platform";

export type BuildPodcastPlaybackActivityContributionInput = Omit<
  CreatePodcastPlaybackActivityContributionInput,
  "id" | "platform"
>;

export function buildPodcastPlaybackActivityContribution(
  input: BuildPodcastPlaybackActivityContributionInput,
) {
  return createPodcastPlaybackActivityContribution({
    ...input,
    id: "web:podcast-provider",
    platform: getActivityPlatform(),
  });
}
