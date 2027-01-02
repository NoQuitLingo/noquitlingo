import { useEffect, useRef, useState } from "react";
import { Platform } from "react-native";
import type { AudiobookChapter } from "@noquitlingo/api";
import { useI18n } from "@noquitlingo/i18n/react";
import { audiobookPlaybackService } from "../../../services/AudiobookPlaybackService";
import { mobileAudioOwnership } from "../../../services/MobileAudioOwnership";
import { reportAudiobookPlaybackFailure } from "../audiobookPlayerActions";
import { useAudiobookPlaybackValue } from "../useAudiobookPlayback";
import { AudiobookChaptersSheet } from "./AudiobookChaptersSheet";

export function AudiobookPlaybackChaptersSheet({
  bookId,
  onDismiss,
  onRemoved,
}: {
  bookId: string;
  onDismiss: () => void;
  onRemoved?: () => void;
}) {
  const { t } = useI18n();
  const currentTrackId = useAudiobookPlaybackValue((state) =>
    state.activeBookId === bookId ? state.currentTrackId : null,
  );
  const book = audiobookPlaybackService.getActiveBook();
  const [selectingTrackId, setSelectingTrackId] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  const requestClose = () => {
    if (Platform.OS === "ios") setClosing(true);
    else onDismiss();
  };
  const selecting = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  if (!book || book.id !== bookId || !currentTrackId) return null;

  const selectChapter = async (chapter: AudiobookChapter) => {
    if (closing || selecting.current || chapter.availability !== "available")
      return;
    const generation = mobileAudioOwnership.getSnapshot()?.generation;
    const isCurrent = () =>
      mounted.current &&
      mobileAudioOwnership.getSnapshot()?.generation === generation &&
      audiobookPlaybackService.getActiveBook() === book;
    if (!isCurrent()) return;
    selecting.current = true;
    setSelectingTrackId(chapter.track_id);
    try {
      const playback = audiobookPlaybackService.getSnapshot();
      // A blocked source has no resumable session. Explicit selection checks
      // again for retained audio or a new secure source.
      if (
        chapter.track_id === playback.currentTrackId &&
        playback.errorCode !== "insecure_audio_source"
      ) {
        if (!playback.isAudioPlaying && !playback.isAudioBuffering) {
          await audiobookPlaybackService.resume();
        }
      } else {
        await audiobookPlaybackService.checkpoint();
        if (!isCurrent()) return;
        await audiobookPlaybackService.playBook({
          book,
          currentTrackId: chapter.track_id,
          playbackRate: playback.playbackRate,
          startPositionSeconds: 0,
        });
      }
      if (
        mounted.current &&
        audiobookPlaybackService.getActiveBook() === book
      ) {
        requestClose();
      }
    } catch (error) {
      if (isCurrent()) {
        reportAudiobookPlaybackFailure(error, t("player:errors.playAudio"));
      }
    } finally {
      selecting.current = false;
      if (mounted.current) setSelectingTrackId(null);
    }
  };

  return (
    <AudiobookChaptersSheet
      book={book}
      currentTrackId={currentTrackId}
      selectingTrackId={selectingTrackId}
      visible={!closing}
      onRequestClose={requestClose}
      onDismiss={onDismiss}
      onRemoved={onRemoved}
      onSelect={(chapter) => void selectChapter(chapter)}
    />
  );
}
