export type PodcastModelId =
  | "nano"
  | "full"
  | "faster-whisper-large-v3"
  | "fun-asr-nano-2512"
  | "qwen3-asr-1.7b";
export type PodcastDevice = { id: string; name: string };
export type PodcastDevicePreferences = {
  provider: "cloud" | "device";
  /** A retired or unreadable selection requires an explicit new choice. */
  model: PodcastModelId | null;
  /** auto, cpu, or a hardware identifier reported by the native engine. */
  hardware: string;
};
export type PodcastModelStatus = {
  id: PodcastModelId;
  installed: boolean;
  bytes: number;
};
export type PrivatePodcastTranscript = {
  revision: string;
  audioSha256: string;
  updatedAt: string;
  durationMs: number;
  text: string;
  segments: Array<{
    text: string;
    start_time: number;
    end_time: number;
    timed_spans: Array<{
      text_start: number;
      text_end: number;
      start_ms: number;
      end_ms: number;
    }>;
  }>;
};
export type PodcastDeviceJob = {
  scope: string;
  episodeId: number;
  requestId: string;
  model: PodcastModelId;
  hardware: string;
};
export type PodcastDeviceProgress =
  | { type: "install"; model: PodcastModelId; received: number }
  | {
      type: "job";
      requestId: string;
      stage: "loading" | "transcribing" | "saving";
      device?: string;
    };
export type PodcastTranscriptionApi = {
  setOwner(scope: string | null): Promise<void>;
  models(): Promise<PodcastModelStatus[]>;
  devices(): Promise<PodcastDevice[]>;
  install(model: PodcastModelId): Promise<void>;
  cancelInstall(model: PodcastModelId): Promise<void>;
  removeModel(model: PodcastModelId): Promise<void>;
  start(job: PodcastDeviceJob): Promise<void>;
  cancel(requestId: string): Promise<void>;
  ready(scope: string, episodeIds: number[]): Promise<number[]>;
  read(
    scope: string,
    episodeId: number,
  ): Promise<PrivatePodcastTranscript | null>;
  removeTranscript(scope: string, episodeId: number): Promise<void>;
  subscribe(listener: (progress: PodcastDeviceProgress) => void): () => void;
};
