import { useCallback, useEffect, useRef, useState } from "react";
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
  const player = useRef<HTMLAudioElement | null>(null);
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
    const wav =
      prepareRecentPodcastReplayWav(
        replayAudio,
        clip.request.end_seconds - clip.request.start_seconds,
      ) ?? clip.wav;
    const url = URL.createObjectURL(new Blob([wav], { type: "audio/wav" }));
    const sound = new Audio(url);
    player.current = sound;
    sound.preload = "auto";
    sound.oncanplay = () => setReady(true);
    sound.onplay = () => setPlaying(true);
    sound.onpause = () => setPlaying(false);
    sound.onended = pause;
    sound.onerror = () => {
      pause();
      setFailed(true);
    };
    const hidden = () => {
      if (document.hidden) pause();
    };
    document.addEventListener("visibilitychange", hidden);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      sound.oncanplay =
        sound.onplay =
        sound.onpause =
        sound.onended =
        sound.onerror =
          null;
      pause();
      player.current = null;
      sound.removeAttribute("src");
      sound.load();
      URL.revokeObjectURL(url);
    };
  }, [clip, pause, replayAudio]);
  const toggle = useCallback(() => {
    const sound = player.current;
    if (!sound) return;
    if (!sound.paused) {
      pause();
      return;
    }
    setFailed(false);
    lease.current = claimShortAudio(pause);
    if (sound.ended) sound.currentTime = 0;
    sound.playbackRate = 1;
    void sound.play().catch(() => {
      if (player.current === sound) {
        pause();
        setFailed(true);
      }
    });
  }, [pause]);
  return { ready, playing, failed, pause, toggle };
}
