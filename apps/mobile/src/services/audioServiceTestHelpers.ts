import { vi } from "vitest";

export function createMockPlayer(overrides: Record<string, any> = {}) {
  const { currentStatus: currentStatusOverride, ...playerOverrides } =
    overrides;
  const currentStatus = {
    currentTime: 1.2,
    didJustFinish: false,
    duration: 60,
    isBuffering: false,
    isLoaded: true,
    playing: false,
    ...(currentStatusOverride || {}),
  };
  const player: Record<string, any> = {
    addListener: vi.fn(() => ({ remove: vi.fn() })),
    clearLockScreenControls: vi.fn(),
    currentTime: currentStatus.currentTime,
    duration: currentStatus.duration,
    isAudioSamplingSupported: true,
    shouldCorrectPitch: false,
    pause: vi.fn(() => {
      player.playing = false;
      player.currentStatus.playing = false;
    }),
    play: vi.fn(() => {
      player.playing = true;
      player.currentStatus.playing = true;
    }),
    playing: currentStatus.playing,
    remove: vi.fn(),
    seekTo: vi.fn().mockResolvedValue(undefined),
    setActiveForLockScreen: vi.fn(),
    setAudioSamplingEnabled: vi.fn(),
    setPlaybackRate: vi.fn(),
    updateLockScreenMetadata: vi.fn(),
    ...playerOverrides,
    currentStatus,
  };
  return player;
}

export function createMedia3Status(overrides: Record<string, any> = {}) {
  return {
    currentTime: 0,
    didJustFinish: false,
    duration: 60,
    durationMillis: 60_000,
    isBuffering: false,
    isLoaded: true,
    playbackState: 3,
    playing: true,
    positionMillis: 0,
    reason: "test",
    sourceGeneration: 1,
    syncScopeId: "test-native-scope",
    ...overrides,
  };
}

export async function flushMicrotasksUntil(
  predicate: () => boolean,
  maxIterations = 10,
) {
  for (let i = 0; i < maxIterations && !predicate(); i += 1) {
    await Promise.resolve();
  }
}
