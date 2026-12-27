import {
  DEFAULT_UI_LOCALE_PREFERENCE,
  isSupportedUiLocale,
  normalizeUiLocalePreference,
} from "@noquitlingo/i18n";
import {
  isExplanationLocale,
  type ExplanationLocale,
} from "@noquitlingo/shared/language";
import {
  DEFAULT_THEME_PREFERENCE,
  normalizeThemePreference,
} from "@noquitlingo/shared/theme";
import {
  DEFAULT_PODCAST_CLIP_SHAKE_STRENGTH,
  isLiveAssistantModel,
  isLookupPronunciationSource,
  isLookupPronunciationServerProvider,
  isPodcastClipShakeStrength,
} from "@noquitlingo/shared/preferences/syncedPreferences";
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { zustandStorage } from "../../lib/storage";
import type { SettingsState } from "./types";
import {
  DEFAULT_NANO_VOICE,
  isNanoVoice,
} from "@noquitlingo/shared/speech/nano/catalog";

const SETTINGS_PERSIST_VERSION = 1;
const DEFAULT_CONTEXTUAL_LOOKUP_MAX_TURNS = 10;

function normalizeContextualLookupMaxTurns(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_CONTEXTUAL_LOOKUP_MAX_TURNS;
  }
  return Math.min(10, Math.max(1, Math.floor(value)));
}

export function stripDeprecatedSettings(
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
  delete supportedState.autoAddLookupToReview;
  delete supportedState.setAutoAddLookupToReview;
  delete supportedState.realtimeCaptionProvider;
  delete supportedState.setRealtimeCaptionProvider;
  delete supportedState.realtimeCaptionWsUrl;
  delete supportedState.mobileHapticsEnabled;
  delete supportedState.setMobileHapticsEnabled;
  return supportedState;
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => ({
      betaFeaturesEnabled: false,
      setBetaFeaturesEnabled: (enabled) =>
        set({ betaFeaturesEnabled: enabled === true }),
      showLiveAssistantShortcut: true,
      setShowLiveAssistantShortcut: (showLiveAssistantShortcut) =>
        set({ showLiveAssistantShortcut }),
      liveAssistantModel: undefined,
      setLiveAssistantModel: (liveAssistantModel) => {
        if (
          liveAssistantModel === null ||
          isLiveAssistantModel(liveAssistantModel)
        ) {
          set({ liveAssistantModel });
        }
      },
      theme: DEFAULT_THEME_PREFERENCE,
      uiLocalePreference: DEFAULT_UI_LOCALE_PREFERENCE,
      iosDictationLocale: "explanation",
      ttsRate: 1.0,
      podcastSpeed: 1.0,
      podcastClipShakeEnabled: true,
      podcastClipShakeStrength: DEFAULT_PODCAST_CLIP_SHAKE_STRENGTH,
      podcastProxyPlaybackEnabled: false,
      podcastWordFocusEnabled: false,
      podcastLiveCaptionLookaheadSeconds: 4,
      podcastKeymapMode: "vim",
      voiceId: "en-US-AndrewMultilingualNeural",
      notificationsEnabled: false,
      reminderTime: "20:00",
      autoPronounce: true,
      lookupPronunciationSource: "client",
      lookupPronunciationServerProvider: "default",
      lookupPronunciationClientVoice: DEFAULT_NANO_VOICE,
      markerModePrefetchExplanation: true,
      readingWordWiseEnabled: false,
      readingWordWiseIncludeUnhighlightedCollocations: false,
      collocationDisplayLevel: "core",
      focusListeningQuickMarkEnabled: true,
      focusListeningTranscriptRevealOnDemand: true,
      activeWordbookWords: [],
      activeWordbookPhrases: [],
      audiobookSubtitleOffsetSeconds: 0,
      unclearMarkAutoReplayCount: 2,
      unclearMarkRevealContextOnFinalReplay: true,
      backendOverrideEnabled: false,
      backendBaseUrl: "",
      enabledDictionarySourceIds: [],
      enabledDictionarySourceSelectionExplicit: false,
      contextualLookupMaxTurns: DEFAULT_CONTEXTUAL_LOOKUP_MAX_TURNS,
      learningLanguage: "en",
      explanationLocale: null,
      lastReviewMode: null,
      setTheme: (theme) => set({ theme }),
      setUiLocalePreference: (uiLocalePreference) =>
        set({
          uiLocalePreference: normalizeUiLocalePreference(uiLocalePreference),
        }),
      setIosDictationLocale: (iosDictationLocale) =>
        set({
          iosDictationLocale: isSupportedUiLocale(iosDictationLocale)
            ? iosDictationLocale
            : "explanation",
        }),
      setTtsRate: (ttsRate) => set({ ttsRate }),
      setPodcastSpeed: (podcastSpeed) => set({ podcastSpeed }),
      setPodcastClipShakeEnabled: (podcastClipShakeEnabled) =>
        set({ podcastClipShakeEnabled }),
      setPodcastClipShakeStrength: (podcastClipShakeStrength) => {
        if (isPodcastClipShakeStrength(podcastClipShakeStrength))
          set({ podcastClipShakeStrength });
      },
      setPodcastProxyPlaybackEnabled: (podcastProxyPlaybackEnabled) =>
        set({ podcastProxyPlaybackEnabled }),
      setPodcastWordFocusEnabled: (podcastWordFocusEnabled) =>
        set({ podcastWordFocusEnabled }),
      setPodcastLiveCaptionLookaheadSeconds: (
        podcastLiveCaptionLookaheadSeconds,
      ) => set({ podcastLiveCaptionLookaheadSeconds }),
      setPodcastKeymapMode: (podcastKeymapMode) => set({ podcastKeymapMode }),
      setVoiceId: (voiceId) => set({ voiceId }),
      setNotificationsEnabled: (notificationsEnabled) =>
        set({ notificationsEnabled }),
      setReminderTime: (reminderTime) => set({ reminderTime }),
      setAutoPronounce: (autoPronounce) => set({ autoPronounce }),
      setLookupPronunciationSource: (lookupPronunciationSource) =>
        set({ lookupPronunciationSource }),
      setLookupPronunciationServerProvider: (
        lookupPronunciationServerProvider,
      ) => set({ lookupPronunciationServerProvider }),
      setLookupPronunciationClientVoice: (lookupPronunciationClientVoice) => {
        if (isNanoVoice(lookupPronunciationClientVoice))
          set({ lookupPronunciationClientVoice });
      },
      setMarkerModePrefetchExplanation: (markerModePrefetchExplanation) =>
        set({ markerModePrefetchExplanation }),
      setReadingWordWiseEnabled: (readingWordWiseEnabled) =>
        set({ readingWordWiseEnabled }),
      setReadingWordWiseIncludeUnhighlightedCollocations: (
        readingWordWiseIncludeUnhighlightedCollocations,
      ) => set({ readingWordWiseIncludeUnhighlightedCollocations }),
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
      setUnclearMarkRevealContextOnFinalReplay: (
        unclearMarkRevealContextOnFinalReplay,
      ) => set({ unclearMarkRevealContextOnFinalReplay }),
      setBackendOverrideEnabled: (backendOverrideEnabled) =>
        set({ backendOverrideEnabled }),
      setBackendBaseUrl: (backendBaseUrl) => set({ backendBaseUrl }),
      setEnabledDictionarySourceIds: (enabledDictionarySourceIds) =>
        set({
          enabledDictionarySourceIds,
          enabledDictionarySourceSelectionExplicit: true,
        }),
      setContextualLookupMaxTurns: (contextualLookupMaxTurns) =>
        set({
          contextualLookupMaxTurns: normalizeContextualLookupMaxTurns(
            contextualLookupMaxTurns,
          ),
        }),
      setLearningLanguage: () => set({ learningLanguage: "en" }),
      setExplanationLocale: (explanationLocale: ExplanationLocale) =>
        set({ explanationLocale }),
      setLastReviewMode: (lastReviewMode) => set({ lastReviewMode }),
    }),
    {
      name: "noquitlingo-settings",
      storage: createJSONStorage(() => zustandStorage),
      version: SETTINGS_PERSIST_VERSION,
      // Only the account-scoped preference journal owns the live recipient.
      partialize: ({ liveAssistantModel: _, ...settings }) => settings,
      migrate: (persistedState) =>
        stripDeprecatedSettings(persistedState) as unknown as SettingsState,
      merge: (persisted, current) => {
        const supportedPersisted = stripDeprecatedSettings(persisted);
        return {
          ...current,
          ...supportedPersisted,
          liveAssistantModel: current.liveAssistantModel,
          betaFeaturesEnabled: supportedPersisted.betaFeaturesEnabled === true,
          podcastWordFocusEnabled:
            supportedPersisted.podcastWordFocusEnabled === true,
          showLiveAssistantShortcut:
            typeof supportedPersisted.showLiveAssistantShortcut === "boolean"
              ? supportedPersisted.showLiveAssistantShortcut
              : current.showLiveAssistantShortcut,
          podcastClipShakeStrength: isPodcastClipShakeStrength(
            supportedPersisted.podcastClipShakeStrength,
          )
            ? supportedPersisted.podcastClipShakeStrength
            : current.podcastClipShakeStrength,
          enabledDictionarySourceSelectionExplicit:
            supportedPersisted.enabledDictionarySourceSelectionExplicit ===
            true,
          lookupPronunciationSource: isLookupPronunciationSource(
            supportedPersisted.lookupPronunciationSource,
          )
            ? supportedPersisted.lookupPronunciationSource
            : "client",
          lookupPronunciationServerProvider:
            isLookupPronunciationServerProvider(
              supportedPersisted.lookupPronunciationServerProvider,
            )
              ? supportedPersisted.lookupPronunciationServerProvider
              : "default",
          lookupPronunciationClientVoice: isNanoVoice(
            supportedPersisted.lookupPronunciationClientVoice,
          )
            ? supportedPersisted.lookupPronunciationClientVoice
            : DEFAULT_NANO_VOICE,
          theme: normalizeThemePreference(supportedPersisted.theme),
          uiLocalePreference: normalizeUiLocalePreference(
            supportedPersisted.uiLocalePreference,
          ),
          // Legacy "app" was automatic, not an explicit speech locale.
          iosDictationLocale: isSupportedUiLocale(
            supportedPersisted.iosDictationLocale,
          )
            ? supportedPersisted.iosDictationLocale
            : "explanation",
          contextualLookupMaxTurns: normalizeContextualLookupMaxTurns(
            supportedPersisted.contextualLookupMaxTurns ??
              current.contextualLookupMaxTurns,
          ),
          explanationLocale: isExplanationLocale(
            supportedPersisted.explanationLocale,
          )
            ? supportedPersisted.explanationLocale
            : current.explanationLocale,
          activeWordbookWords: [],
          activeWordbookPhrases: [],
        };
      },
    },
  ),
);

export function waitForSettingsStoreHydration(): Promise<void> {
  if (useSettingsStore.persist.hasHydrated()) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    let settled = false;
    let unsubscribe: (() => void) | undefined;
    const finish = () => {
      if (settled) return;
      settled = true;
      unsubscribe?.();
      resolve();
    };

    unsubscribe = useSettingsStore.persist.onFinishHydration(finish);
    if (useSettingsStore.persist.hasHydrated()) {
      finish();
    }
    if (settled) {
      unsubscribe();
    }
  });
}
