import { create } from "zustand";
import type { PodcastPlayerState } from "./types";

export const usePodcastStore = create<PodcastPlayerState>((set) => ({
  // Initial State
  currentEpisode: null,
  isPlaying: false,
  position: 0,
  duration: 1,
  isBuffering: false,
  playbackRate: 1.0,
  playbackError: null,

  // Actions
  setEpisode: (episode) =>
    set((state) => ({
      currentEpisode: episode,
      playbackError:
        state.currentEpisode?.id === episode.id ? state.playbackError : null,
    })),
  setEpisodeProgress: (episode, position, duration) =>
    set((state) => ({
      currentEpisode: episode,
      position,
      duration,
      playbackError:
        state.currentEpisode?.id === episode.id ? state.playbackError : null,
    })),
  setIsPlaying: (isPlaying) => set({ isPlaying }),
  setProgress: (position, duration) => set({ position, duration }),
  setBuffering: (isBuffering) => set({ isBuffering }),
  setPlaybackError: (playbackError) => set({ playbackError }),
  setRate: (rate) => set({ playbackRate: rate }),
  reset: () =>
    set({
      currentEpisode: null,
      isPlaying: false,
      position: 0,
      duration: 1,
      isBuffering: false,
      playbackError: null,
    }),
}));

// Selectors
export const selectCurrentEpisode = (state: PodcastPlayerState) =>
  state.currentEpisode;
export const selectIsPlaying = (state: PodcastPlayerState) => state.isPlaying;
export const selectProgress = (state: PodcastPlayerState) => ({
  position: state.position,
  duration: state.duration,
  percent: (state.position / state.duration) * 100,
});
