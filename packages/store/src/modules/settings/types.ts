export interface SettingsState {
  theme: "dark" | "light";
  ttsRate: number;
  podcastSpeed: number;
  voiceId: string;
  notificationsEnabled: boolean;
  reminderTime: string;
  autoPronounce: boolean;
  collocationDisplayLevel: "basic" | "core" | "full";
  podcastSubtitleOffsetSeconds: number;
  audiobookSubtitleOffsetSeconds: number;
  unclearMarkAutoReplayCount: number;
  backendOverrideEnabled: boolean;
  backendBaseUrl: string;
  transcriptionRemoteEnabled: boolean;
  transcriptionRemoteProvider: "custom" | "aliyun_official" | "faster_whisper";
  transcriptionRemoteUrl: string;
  transcriptionRemoteApiKey?: string;
  transcriptionRemoteAliyunApiKey?: string;
  transcriptionRemoteModel?: string;
  setTheme: (theme: "dark" | "light") => void;
  setTtsRate: (rate: number) => void;
  setPodcastSpeed: (rate: number) => void;
  setVoiceId: (id: string) => void;
  setNotificationsEnabled: (enabled: boolean) => void;
  setReminderTime: (time: string) => void;
  setAutoPronounce: (enabled: boolean) => void;
  setCollocationDisplayLevel: (level: "basic" | "core" | "full") => void;
  setPodcastSubtitleOffsetSeconds: (seconds: number) => void;
  setAudiobookSubtitleOffsetSeconds: (seconds: number) => void;
  setUnclearMarkAutoReplayCount: (count: number) => void;
  setBackendOverrideEnabled: (enabled: boolean) => void;
  setBackendBaseUrl: (url: string) => void;
  setTranscriptionRemoteEnabled: (enabled: boolean) => void;
  setTranscriptionRemoteProvider: (
    provider: "custom" | "aliyun_official" | "faster_whisper",
  ) => void;
  setTranscriptionRemoteUrl: (url: string) => void;
  setTranscriptionRemoteApiKey: (apiKey: string) => void;
  setTranscriptionRemoteAliyunApiKey: (apiKey: string) => void;
  setTranscriptionRemoteModel: (model: string) => void;
}
