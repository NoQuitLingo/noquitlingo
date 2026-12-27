import type {
  LookupPronunciationSource,
  LookupPronunciationServerProvider,
  PodcastClipShakeStrength,
} from "@noquitlingo/shared";
import type { LiveAssistantModelId } from "@noquitlingo/api";
import type { SupportedUiLocale, UiLocalePreference } from "@noquitlingo/i18n";
import type { ExplanationLocale } from "@noquitlingo/shared/language";
import type { ThemePreference } from "@noquitlingo/shared/theme";
import type { NanoVoiceId } from "@noquitlingo/shared/speech/nano/catalog";

export interface SettingsState {
  betaFeaturesEnabled: boolean;
  setBetaFeaturesEnabled: (enabled: boolean) => void;
  showLiveAssistantShortcut: boolean;
  setShowLiveAssistantShortcut: (visible: boolean) => void;
  liveAssistantModel: LiveAssistantModelId | null | undefined;
  setLiveAssistantModel: (model: LiveAssistantModelId | null) => void;
  theme: ThemePreference;
  uiLocalePreference: UiLocalePreference;
  /** Device-local iOS dictation language; automatic follows explanation locale. */
  iosDictationLocale: "explanation" | SupportedUiLocale;
  ttsRate: number;
  podcastSpeed: number;
  podcastClipShakeEnabled: boolean;
  podcastClipShakeStrength: PodcastClipShakeStrength;
  podcastProxyPlaybackEnabled: boolean;
  podcastWordFocusEnabled: boolean;
  podcastLiveCaptionLookaheadSeconds: number;
  podcastKeymapMode: "standard" | "vim";
  voiceId: string;
  notificationsEnabled: boolean;
  reminderTime: string;
  autoPronounce: boolean;
  lookupPronunciationSource: LookupPronunciationSource;
  lookupPronunciationServerProvider: LookupPronunciationServerProvider;
  lookupPronunciationClientVoice: NanoVoiceId;
  markerModePrefetchExplanation: boolean;
  readingWordWiseEnabled: boolean;
  readingWordWiseIncludeUnhighlightedCollocations: boolean;
  collocationDisplayLevel: "basic" | "core" | "full";
  focusListeningQuickMarkEnabled: boolean;
  focusListeningTranscriptRevealOnDemand: boolean;
  activeWordbookWords: string[];
  activeWordbookPhrases: string[];
  audiobookSubtitleOffsetSeconds: number;
  unclearMarkAutoReplayCount: number;
  unclearMarkRevealContextOnFinalReplay: boolean;
  backendOverrideEnabled: boolean;
  backendBaseUrl: string;
  enabledDictionarySourceIds: string[];
  /** Local projection of explicit preference intent; never a synced key. */
  enabledDictionarySourceSelectionExplicit?: boolean;
  contextualLookupMaxTurns: number;
  learningLanguage: string;
  explanationLocale: ExplanationLocale | null;
  // Most recently active review workspace mode, used to restore the hub's
  // active mode on entry. Null until a mode has been opened.
  lastReviewMode: "sentence" | "reading" | "podcast" | null;
  setTheme: (theme: ThemePreference) => void;
  setUiLocalePreference: (preference: UiLocalePreference) => void;
  setIosDictationLocale: (locale: "explanation" | SupportedUiLocale) => void;
  setTtsRate: (rate: number) => void;
  setPodcastSpeed: (rate: number) => void;
  setPodcastClipShakeEnabled: (enabled: boolean) => void;
  setPodcastClipShakeStrength: (strength: PodcastClipShakeStrength) => void;
  setPodcastProxyPlaybackEnabled: (enabled: boolean) => void;
  setPodcastWordFocusEnabled: (enabled: boolean) => void;
  setPodcastLiveCaptionLookaheadSeconds: (seconds: number) => void;
  setPodcastKeymapMode: (mode: "standard" | "vim") => void;
  setVoiceId: (id: string) => void;
  setNotificationsEnabled: (enabled: boolean) => void;
  setReminderTime: (time: string) => void;
  setAutoPronounce: (enabled: boolean) => void;
  setLookupPronunciationSource: (source: LookupPronunciationSource) => void;
  setLookupPronunciationServerProvider: (
    provider: LookupPronunciationServerProvider,
  ) => void;
  setLookupPronunciationClientVoice: (voice: NanoVoiceId) => void;
  setMarkerModePrefetchExplanation: (enabled: boolean) => void;
  setReadingWordWiseEnabled: (enabled: boolean) => void;
  setReadingWordWiseIncludeUnhighlightedCollocations: (
    enabled: boolean,
  ) => void;
  setCollocationDisplayLevel: (level: "basic" | "core" | "full") => void;
  setFocusListeningQuickMarkEnabled: (enabled: boolean) => void;
  setFocusListeningTranscriptRevealOnDemand: (enabled: boolean) => void;
  setActiveWordbookWords: (words: string[]) => void;
  setActiveWordbookPhrases: (phrases: string[]) => void;
  setAudiobookSubtitleOffsetSeconds: (seconds: number) => void;
  setUnclearMarkAutoReplayCount: (count: number) => void;
  setUnclearMarkRevealContextOnFinalReplay: (enabled: boolean) => void;
  setBackendOverrideEnabled: (enabled: boolean) => void;
  setBackendBaseUrl: (url: string) => void;
  setEnabledDictionarySourceIds: (sourceIds: string[]) => void;
  setContextualLookupMaxTurns: (maxTurns: number) => void;
  setLearningLanguage: (language: string) => void;
  setExplanationLocale: (locale: ExplanationLocale) => void;
  setLastReviewMode: (mode: "sentence" | "reading" | "podcast" | null) => void;
}
