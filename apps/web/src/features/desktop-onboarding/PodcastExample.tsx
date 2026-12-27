import { useEffect, useReducer, useRef, useState } from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  useLocalPodcastTranscription,
  type RecentPodcastAudioWindow,
} from "@noquitlingo/shared";
import { PlayerBarSurface } from "../../components/podcast/PlayerBar";
import PodcastCoverPlayButton from "../../components/podcast/PodcastCoverPlayButton";
import {
  createInitialLiveCaptionState,
  reduceLiveCaptionState,
} from "../../context/podcast/realtimeCaptionState";
import { encodePcm16 } from "../../views/player/recentPodcastAudio";
import { useToast } from "../../components/ui/Toast";
import recording from "./artwork/rainy-morning.mp3";
import artwork from "./artwork/rain.svg";

// A locally narrated English passage. All times refer to the bundled file.
const showName = "Everyday English";
const episodeName = "A Rainy Morning";
const starts = [0, 3.4, 6.8, 10, 14, 17, 20.5, 26, 29.5];
const lines = [
  "I woke up to the sound of rain.",
  "We wanted to walk to the park.",
  "The street was almost empty.",
  "We left the house and crossed the road.",
  "The rain got heavier.",
  "We made a beeline for the café.",
  "By the time we got to the door, our shoes were soaked.",
  "We ordered two hot chocolates.",
  "We waited for the rain to let up.",
];
const feed = {
  id: 1,
  title: showName,
  rss_url: "",
  image_url: artwork,
};
const episode = {
  id: 1,
  guid: "lesson-rain",
  title: episodeName,
  audio_url: recording,
  image_url: artwork,
  duration_seconds: 33,
  transcript_status: "completed",
};

async function readTranscript(window: RecentPodcastAudioWindow) {
  const { pcmBase64, mediaStartSeconds, mediaEndSeconds } = window;
  const text = lines
    .filter(
      (_, i) =>
        (starts[i + 1] ?? 33) > mediaStartSeconds &&
        starts[i] < mediaEndSeconds,
    )
    .join(" ");
  return {
    text,
    content_language: "en",
    media_start_seconds: mediaStartSeconds,
    media_end_seconds: mediaEndSeconds,
    prepared_audio: {
      pcm_base64: pcmBase64,
      duration_seconds: mediaEndSeconds - mediaStartSeconds,
      sample_rate_hz: 16000 as const,
      channels: 1 as const,
      encoding: "pcm_s16le" as const,
    },
  };
}

export function PodcastExample({ subtitles }: { subtitles: boolean }) {
  const { t } = useI18n();
  const { addToast } = useToast();
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [opened, setOpened] = useState(false);
  const [captions, dispatch] = useReducer(
    reduceLiveCaptionState,
    undefined,
    createInitialLiveCaptionState,
  );
  const [cc, setCC] = useState(false);
  const activeLine = starts.reduce(
    (last, start, index) => (time >= start ? index : last),
    0,
  );
  useEffect(() => {
    if (!cc) return;
    dispatch({
      type: "prepared-sync",
      status: playing ? "synced" : "paused",
      partialText: lines[activeLine],
      recentSegments: lines.slice(Math.max(0, activeLine - 2), activeLine),
    });
  }, [cc, activeLine, playing]);
  const stopCaptions = () => {
    setCC(false);
    dispatch({ type: "clear" });
    dispatch({ type: "status", status: "idle" });
  };
  const play = () => {
    const player = audio.current;
    if (!player) return;
    if (!opened) {
      setOpened(true);
      player.currentTime = 15;
    }
    void player
      .play()
      .catch(() =>
        addToast(t("player:recentTranscription.unavailable"), "warning"),
      );
  };
  const toggle = () =>
    audio.current?.paused ? play() : audio.current?.pause();
  const seek = (seconds: number) => {
    if (audio.current)
      audio.current.currentTime = Math.min(33, Math.max(0, seconds));
  };
  const resume = useRef(false);
  const clip = useLocalPodcastTranscription(
    {
      episodeId: episode.id,
      identity: episode.guid,
      async snapshot() {
        const player = audio.current;
        if (!player) return null;
        const end = player.currentTime;
        if (end < 15) return null;
        const start = end - 15;
        const data = await fetch(recording).then((res) => res.arrayBuffer());
        const buffer = await new OfflineAudioContext(
          1,
          1,
          16000,
        ).decodeAudioData(data);
        const samples = buffer
          .getChannelData(0)
          .subarray(Math.floor(start * 16000), Math.floor(end * 16000));
        const pcmBase64 = encodePcm16(samples, 16000);
        return {
          pcmBase64,
          mediaStartSeconds: start,
          mediaEndSeconds: end,
          captureStage: "pre_speed",
          playbackRate: 1,
          isCurrent: () => audio.current === player,
        };
      },
      pause() {
        resume.current = playing;
        audio.current?.pause();
      },
    },
    readTranscript,
  );
  const close = () => {
    clip.clear();
    if (resume.current) play();
    resume.current = false;
  };
  return (
    <>
      <audio
        ref={audio}
        src={recording}
        preload="auto"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
        onRateChange={(event) => setSpeed(event.currentTarget.playbackRate)}
        onEnded={stopCaptions}
      />
      <div className="mx-auto max-w-3xl">
        <h2 className="mb-6 font-serif text-4xl font-semibold">{feed.title}</h2>
        <div className="flex items-center gap-6 rounded-2xl border border-border-subtle bg-surface-card p-6">
          <PodcastCoverPlayButton
            imageUrl={artwork}
            isCurrent={opened}
            isPlaying={playing}
            sizeClassName="size-28 sm:size-36"
            iconClassName="size-8"
            onClick={toggle}
            aria-description={episode.title}
          />
          <div>
            <button
              type="button"
              onClick={toggle}
              className="text-start font-serif text-2xl font-semibold hover:underline"
            >
              {episode.title}
            </button>
            <p className="mt-2 text-text-secondary">
              {t(
                subtitles
                  ? "settings:aiConsent.live_cc.summary"
                  : "settings:aiConsent.demo.clipHint",
              )}
            </p>
          </div>
        </div>
      </div>
      {opened && (
        <PlayerBarSurface
          lesson
          pathname="/podcast"
          currentEpisode={episode}
          currentFeed={feed}
          isPlaying={playing}
          isLoading={false}
          playbackPhase={playing ? "playing" : "paused"}
          currentTime={time}
          duration={33}
          playbackRate={speed}
          togglePlayPause={toggle}
          stop={() => {
            audio.current?.pause();
            setOpened(false);
            stopCaptions();
            clip.clear();
          }}
          skip={(delta) => seek(time + delta)}
          seek={seek}
          setPlaybackRate={(rate) => {
            if (audio.current) audio.current.playbackRate = rate;
          }}
          liveCaptions={{ ...captions, isAvailable: subtitles }}
          startLiveCaptions={() => setCC(true)}
          stopLiveCaptions={stopCaptions}
          loadCurrentList={async () => ({
            source_type: "single",
            order_mode: "ordered",
            current_episode: { episode, feed },
            upcoming: [],
            is_complete: true,
          })}
          recentTranscription={
            subtitles
              ? undefined
              : {
                  ...clip,
                  close,
                  clear: close,
                  transcribe: () =>
                    clip.transcribe({
                      onNotReady: () =>
                        addToast(
                          t("player:recentTranscription.notReadyNotice"),
                          "info",
                        ),
                    }),
                }
          }
        />
      )}
    </>
  );
}
