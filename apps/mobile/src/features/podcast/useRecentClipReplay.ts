import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { createAudioPlayer, type AudioPlayer } from "expo-audio";
import { File, Paths } from "expo-file-system";
import {
  claimShortAudio,
  prepareRecentPodcastReplayWav,
  type PreparedRecentPodcastClip,
  type RecentPodcastReplayAudio,
} from "@lumoralingo/shared";

export function useRecentClipReplay(
  clip: PreparedRecentPodcastClip | null,
  replayAudio?: RecentPodcastReplayAudio,
) {
  const player = useRef<AudioPlayer | null>(null);
  const lease = useRef<ReturnType<typeof claimShortAudio> | null>(null);
  const [playing, setPlaying] = useState(false);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const pause = useCallback(() => {
    lease.current?.release();
    lease.current = null;
    player.current?.pause();
    setPlaying(false);
  }, []);
  useEffect(() => {
    setReady(false);
    setFailed(false);
    if (!clip) return;
    const file = new File(
      Paths.cache,
      `podcast-recent-${clip.request.capture_id}.wav`,
    );
    let sound: AudioPlayer | null = null;
    let removeStatus: (() => void) | undefined;
    try {
      file.write(
        prepareRecentPodcastReplayWav(
          replayAudio,
          clip.request.end_seconds - clip.request.start_seconds,
        ) ?? clip.wav,
      );
      sound = createAudioPlayer({ uri: file.uri }, { updateInterval: 250 });
      player.current = sound;
      const subscription = sound.addListener(
        "playbackStatusUpdate",
        (status) => {
          setReady(status.isLoaded);
          setPlaying(status.playing);
          if (status.didJustFinish) {
            lease.current?.release();
            lease.current = null;
            setPlaying(false);
          }
        },
      );
      removeStatus = () => subscription.remove();
    } catch {
      setFailed(true);
    }
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") pause();
    });
    return () => {
      subscription.remove();
      removeStatus?.();
      pause();
      player.current = null;
      sound?.remove();
      if (file.exists) file.delete();
    };
  }, [clip, pause, replayAudio]);
  const toggle = useCallback(async () => {
    const sound = player.current;
    if (!sound) return;
    if (sound.playing) {
      pause();
      return;
    }
    setFailed(false);
    const next = claimShortAudio(pause);
    lease.current = next;
    try {
      await next.ready;
      if (!next.isCurrent() || player.current !== sound) return;
      if (sound.currentTime >= sound.duration - 0.1) await sound.seekTo(0);
      if (!next.isCurrent() || player.current !== sound) return;
      sound.setPlaybackRate(1);
      sound.play();
    } catch {
      if (player.current === sound) {
        pause();
        setFailed(true);
      }
    }
  }, [pause]);
  return { ready, playing, failed, pause, toggle };
}
