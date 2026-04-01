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
      voiceId: "en-US-AndrewMultilingualNeural",
      notificationsEnabled: false,
      reminderTime: "20:00",
      autoPronounce: true,
      collocationDisplayLevel: "core",
      podcastSubtitleOffsetSeconds: 0,
      audiobookSubtitleOffsetSeconds: 0,
      unclearMarkAutoReplayCount: 2,
      backendOverrideEnabled: false,
      backendBaseUrl: "",
      transcriptionRemoteEnabled: false,
      transcriptionRemoteProvider: "aliyun_official",
      transcriptionRemoteUrl: "",
      transcriptionRemoteApiKey: "",
      transcriptionRemoteAliyunApiKey: "",
      transcriptionRemoteModel: "fun-asr",
      setTheme: (theme) => set({ theme }),
      setTtsRate: (ttsRate) => set({ ttsRate }),
      setPodcastSpeed: (podcastSpeed) => set({ podcastSpeed }),
      setVoiceId: (voiceId) => set({ voiceId }),
      setNotificationsEnabled: (notificationsEnabled) =>
        set({ notificationsEnabled }),
      setReminderTime: (reminderTime) => set({ reminderTime }),
      setAutoPronounce: (autoPronounce) => set({ autoPronounce }),
      setCollocationDisplayLevel: (collocationDisplayLevel) =>
        set({ collocationDisplayLevel }),
      setPodcastSubtitleOffsetSeconds: (podcastSubtitleOffsetSeconds) =>
        set({ podcastSubtitleOffsetSeconds }),
      setAudiobookSubtitleOffsetSeconds: (audiobookSubtitleOffsetSeconds) =>
        set({ audiobookSubtitleOffsetSeconds }),
      setUnclearMarkAutoReplayCount: (unclearMarkAutoReplayCount) =>
        set({ unclearMarkAutoReplayCount }),
      setBackendOverrideEnabled: (backendOverrideEnabled) =>
        set({ backendOverrideEnabled }),
      setBackendBaseUrl: (backendBaseUrl) => set({ backendBaseUrl }),
      setTranscriptionRemoteEnabled: (transcriptionRemoteEnabled) =>
        set({ transcriptionRemoteEnabled }),
      setTranscriptionRemoteProvider: (transcriptionRemoteProvider) =>
        set({ transcriptionRemoteProvider }),
      setTranscriptionRemoteUrl: (transcriptionRemoteUrl) =>
        set({ transcriptionRemoteUrl }),
      setTranscriptionRemoteApiKey: (transcriptionRemoteApiKey) =>
        set({ transcriptionRemoteApiKey }),
      setTranscriptionRemoteAliyunApiKey: (transcriptionRemoteAliyunApiKey) =>
        set({ transcriptionRemoteAliyunApiKey }),
      setTranscriptionRemoteModel: (transcriptionRemoteModel) =>
        set({ transcriptionRemoteModel }),
    }),
    {
      name: "lumoralingo-settings",
      storage: createJSONStorage(() => zustandStorage),
    },
  ),
);
