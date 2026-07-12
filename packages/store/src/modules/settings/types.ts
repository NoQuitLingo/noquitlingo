export interface SettingsState {
  theme: "dark" | "light";
  ttsRate: number;
  podcastSpeed: number;
  podcastProxyPlaybackEnabled: boolean;
  podcastLiveCaptionLookaheadSeconds: number;
  podcastKeymapMode: "standard" | "vim";
  voiceId: string;
  notificationsEnabled: boolean;
  reminderTime: string;
  autoPronounce: boolean;
  autoAddLookupToReview: boolean;
  markerModePrefetchExplanation: boolean;
  collocationDisplayLevel: "basic" | "core" | "full";
  focusListeningQuickMarkEnabled: boolean;
  focusListeningTranscriptRevealOnDemand: boolean;
  activeWordbookWords: string[];
  activeWordbookPhrases: string[];
  podcastSubtitleOffsetSeconds: number;
  audiobookSubtitleOffsetSeconds: number;
  unclearMarkAutoReplayCount: number;
  backendOverrideEnabled: boolean;
  backendBaseUrl: string;
  realtimeCaptionProvider: string;
  enabledDictionarySourceIds: string[];
  learningLanguage: string;
  // Most recently active review workspace mode, used to restore the hub's
  // active mode on entry. Null until a mode has been opened.
  lastReviewMode: "sentence" | "reading" | "podcast" | null;
  setTheme: (theme: "dark" | "light") => void;
  setTtsRate: (rate: number) => void;
  setPodcastSpeed: (rate: number) => void;
  setPodcastProxyPlaybackEnabled: (enabled: boolean) => void;
  setPodcastLiveCaptionLookaheadSeconds: (seconds: number) => void;
  setPodcastKeymapMode: (mode: "standard" | "vim") => void;
  setVoiceId: (id: string) => void;
  setNotificationsEnabled: (enabled: boolean) => void;
  setReminderTime: (time: string) => void;
  setAutoPronounce: (enabled: boolean) => void;
  setAutoAddLookupToReview: (enabled: boolean) => void;
  setMarkerModePrefetchExplanation: (enabled: boolean) => void;
  setCollocationDisplayLevel: (level: "basic" | "core" | "full") => void;
  setFocusListeningQuickMarkEnabled: (enabled: boolean) => void;
  setFocusListeningTranscriptRevealOnDemand: (enabled: boolean) => void;
  setActiveWordbookWords: (words: string[]) => void;
  setActiveWordbookPhrases: (phrases: string[]) => void;
  setPodcastSubtitleOffsetSeconds: (seconds: number) => void;
  setAudiobookSubtitleOffsetSeconds: (seconds: number) => void;
  setUnclearMarkAutoReplayCount: (count: number) => void;
  setBackendOverrideEnabled: (enabled: boolean) => void;
  setBackendBaseUrl: (url: string) => void;
  setRealtimeCaptionProvider: (provider: string) => void;
  setEnabledDictionarySourceIds: (sourceIds: string[]) => void;
  setLearningLanguage: (language: string) => void;
  setLastReviewMode: (
    mode: "sentence" | "reading" | "podcast" | null,
  ) => void;
}
