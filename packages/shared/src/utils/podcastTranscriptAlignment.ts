/** One bounded window from the current playback source, not a new media fetch. */
export interface PodcastAlignmentWindow {
  pcmBase64: string;
  mediaStartSeconds: number;
  mediaEndSeconds: number;
  /** Clock metadata belongs to this frozen snapshot, never a later player rate. */
  captureStage?: "pre_speed" | "post_speed";
  playbackRate?: number;
  /** False after source/seek/rate/discontinuity or player ownership changes. */
  isCurrent: () => boolean;
  /** Retires an applied correction on replacement/reload, but not ordinary seek. */
  isSameSource?: () => boolean;
}
