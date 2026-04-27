import { podcastApi } from "@lumoralingo/api";
import {
  PodcastSessionTrackerCore,
  type PodcastSessionSnapshot,
  type PodcastSessionTrackerOptions,
} from "@lumoralingo/shared";

export type { PodcastSessionSnapshot };

export class PodcastSessionTracker extends PodcastSessionTrackerCore {
  constructor(options: PodcastSessionTrackerOptions) {
    super(options, {
      startListeningSessionV2: podcastApi.session.startV2,
      ingestListeningSessionV2: podcastApi.session.ingestV2,
      endListeningSessionV2: podcastApi.session.endV2,
    });
  }
}
