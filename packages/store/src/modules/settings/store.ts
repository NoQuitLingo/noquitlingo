import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { zustandStorage } from "../../lib/storage";
import type { SettingsState } from "./types";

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
      podcastSubtitleOffsetSeconds: 0,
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
      setPodcastSubtitleOffsetSeconds: (podcastSubtitleOffsetSeconds) =>
        set({ podcastSubtitleOffsetSeconds }),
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
      merge: (persisted, current) => ({
        ...current,
        ...(persisted as Partial<SettingsState>),
        activeWordbookWords: [],
        activeWordbookPhrases: [],
      }),
    },
  ),
);
