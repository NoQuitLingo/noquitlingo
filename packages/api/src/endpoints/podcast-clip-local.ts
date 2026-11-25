import type { components } from "../schema";
import type {
  PodcastReviewInventoryResponse,
  PodcastReviewSessionResponse,
} from "./podcast-review";

export type PodcastClipPreparation =
  components["schemas"]["PodcastClipPreparation"];
export type PodcastClipPrepared = components["schemas"]["PodcastClipPrepared"];
export type PodcastClipBasis = components["schemas"]["PodcastClipBasis"];
export type PodcastClipCommand =
  components["schemas"]["PodcastClipLocalCommand"]["command"];
export type PodcastClipReceipt =
  components["schemas"]["PodcastClipLocalReceipt"];
export type PodcastClipAudio = Pick<
  components["schemas"]["PodcastReviewClipResponse"],
  "asset_id" | "asset_sha256"
>;
export interface PodcastClipAudioLease {
  uri: string;
  /** Optional local envelope of the verified file. Not a playback prerequisite. */
  waveform?(): Promise<Uint8Array | null>;
  release(): void;
}
export interface PodcastClipSaved {
  status: "saved-local";
  operation_id: string;
  session: PodcastReviewSessionResponse;
}
export interface LocalPodcastClipAccess {
  inventory(options?: {
    localOnly?: boolean;
  }): Promise<PodcastReviewInventoryResponse>;
  subscribe(listener: (change: "scope" | "commit") => void): () => void;
  resume(
    queue: "new" | "due",
    episodeId?: number,
  ): Promise<PodcastReviewSessionResponse | null>;
  retry(queue: "new" | "due", episodeId?: number): Promise<void>;
  start(
    queue: "new" | "due",
    limit: number,
    episodeId?: number,
    preferredClipId?: number,
  ): Promise<PodcastReviewSessionResponse>;
  session(id: string | number): Promise<PodcastReviewSessionResponse>;
  answer(
    session: string | number,
    item: string | number,
    value: {
      outcome: "understood" | "still_unclear";
      assistance: Record<string, boolean>;
    },
  ): Promise<PodcastClipSaved>;
  audio(clip: PodcastClipAudio): Promise<PodcastClipAudioLease>;
}
let access: LocalPodcastClipAccess | undefined;
export const getLocalPodcastClipAccess = () => access;
export function bindLocalPodcastClipAccess(value: LocalPodcastClipAccess) {
  access = value;
  return () => {
    if (access === value) access = undefined;
  };
}
