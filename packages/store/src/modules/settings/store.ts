import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { zustandStorage } from "../../lib/storage";
import type { SettingsState } from "./types";

const SETTINGS_PERSIST_VERSION = 1;

export function stripDeprecatedPodcastSubtitleOffset(
  persistedState: unknown,
): Record<string, unknown> {
  if (!persistedState || typeof persistedState !== "object") {
    return {};
  }
  const supportedState = {
    ...(persistedState as Record<string, unknown>),
  };
  delete supportedState.podcastSubtitleOffsetSeconds;
  delete supportedState.setPodcastSubtitleOffsetSeconds;
  return supportedState;
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => ({
      theme: "dark",
      ttsRate: 1.0,
      podcastSpeed: 1.0,
      podcastProxyPlaybackEnabled: false,
      podcastLiveCaptionLookaheadSeconds: 4,
      podcastKeymapMode: "vim",
      voiceId: "en-US-AndrewMultilingualNeural",
      notificationsEnabled: false,
      reminderTime: "20:00",
      autoPronounce: true,
      autoAddLookupToReview: true,
      markerModePrefetchExplanation: true,
      collocationDisplayLevel: "core",
      focusListeningQuickMarkEnabled: true,
      focusListeningTranscriptRevealOnDemand: true,
      activeWordbookWords: [],
      activeWordbookPhrases: [],
      audiobookSubtitleOffsetSeconds: 0,
      unclearMarkAutoReplayCount: 2,
      backendOverrideEnabled: false,
      backendBaseUrl: "",
      realtimeCaptionProvider: "",
      enabledDictionarySourceIds: [],
      learningLanguage: "en",
      lastReviewMode: null,
      setTheme: (theme) => set({ theme }),
      setTtsRate: (ttsRate) => set({ ttsRate }),
      setPodcastSpeed: (podcastSpeed) => set({ podcastSpeed }),
      setPodcastProxyPlaybackEnabled: (podcastProxyPlaybackEnabled) =>
        set({ podcastProxyPlaybackEnabled }),
      setPodcastLiveCaptionLookaheadSeconds: (
        podcastLiveCaptionLookaheadSeconds,
      ) => set({ podcastLiveCaptionLookaheadSeconds }),
      setPodcastKeymapMode: (podcastKeymapMode) => set({ podcastKeymapMode }),
      setVoiceId: (voiceId) => set({ voiceId }),
      setNotificationsEnabled: (notificationsEnabled) =>
        set({ notificationsEnabled }),
      setReminderTime: (reminderTime) => set({ reminderTime }),
      setAutoPronounce: (autoPronounce) => set({ autoPronounce }),
      setAutoAddLookupToReview: (autoAddLookupToReview) =>
        set({ autoAddLookupToReview }),
      setMarkerModePrefetchExplanation: (markerModePrefetchExplanation) =>
        set({ markerModePrefetchExplanation }),
      setCollocationDisplayLevel: (collocationDisplayLevel) =>
        set({ collocationDisplayLevel }),
      setFocusListeningQuickMarkEnabled: (focusListeningQuickMarkEnabled) =>
        set({ focusListeningQuickMarkEnabled }),
      setFocusListeningTranscriptRevealOnDemand: (
        focusListeningTranscriptRevealOnDemand,
      ) => set({ focusListeningTranscriptRevealOnDemand }),
      setActiveWordbookWords: (activeWordbookWords) =>
        set({ activeWordbookWords }),
      setActiveWordbookPhrases: (activeWordbookPhrases) =>
        set({ activeWordbookPhrases }),
      setAudiobookSubtitleOffsetSeconds: (audiobookSubtitleOffsetSeconds) =>
        set({ audiobookSubtitleOffsetSeconds }),
      setUnclearMarkAutoReplayCount: (unclearMarkAutoReplayCount) =>
        set({ unclearMarkAutoReplayCount }),
      setBackendOverrideEnabled: (backendOverrideEnabled) =>
        set({ backendOverrideEnabled }),
      setBackendBaseUrl: (backendBaseUrl) => set({ backendBaseUrl }),
      setRealtimeCaptionProvider: (realtimeCaptionProvider) =>
        set({ realtimeCaptionProvider }),
      setEnabledDictionarySourceIds: (enabledDictionarySourceIds) =>
        set({ enabledDictionarySourceIds }),
      setLearningLanguage: () => set({ learningLanguage: "en" }),
      setLastReviewMode: (lastReviewMode) => set({ lastReviewMode }),
    }),
    {
      name: "lumoralingo-settings",
      storage: createJSONStorage(() => zustandStorage),
      version: SETTINGS_PERSIST_VERSION,
      migrate: (persistedState) =>
        stripDeprecatedPodcastSubtitleOffset(
          persistedState,
        ) as unknown as SettingsState,
      merge: (persisted, current) => ({
        ...current,
        ...stripDeprecatedPodcastSubtitleOffset(persisted),
        activeWordbookWords: [],
        activeWordbookPhrases: [],
      }),
    },
  ),
);
