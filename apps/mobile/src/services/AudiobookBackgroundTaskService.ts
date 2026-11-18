import type { AudiobookBook, AudiobookChapter } from "@lumoralingo/api";
import {
  removeAudiobookBackgroundTask,
  upsertAudiobookBackgroundTask,
} from "@lumoralingo/shared/current-activity";

import { getActiveMobilePersistenceScope } from "../lib/persistenceScope";

export function mobileAudiobookTranscriptionTaskId(
  bookId: string,
  trackId: string,
) {
  return `transcription:${bookId}:${trackId}`;
}

function publish(
  ownerScope: string,
  book: Pick<AudiobookBook, "id" | "title">,
  chapter: AudiobookChapter,
) {
  upsertAudiobookBackgroundTask({
    id: mobileAudiobookTranscriptionTaskId(book.id, chapter.track_id),
    ownerScope,
    kind: "transcription",
    platform: "mobile",
    sourceId: "mobile:audiobook-transcription",
    resource: {
      type: "audiobook_chapter",
      id: chapter.track_id,
      title: chapter.title,
      sourceId: book.id,
      sourceTitle: book.title,
    },
    stage:
      chapter.transcript_status === "generating" ? "transcribing" : "queued",
  });
}

export async function captureMobileAudiobookTaskOwnerScope(): Promise<string> {
  return (await getActiveMobilePersistenceScope()).scopeId;
}

export async function registerMobileAudiobookTranscriptionTask(
  ownerScope: string,
  book: Pick<AudiobookBook, "id" | "title">,
  chapter: AudiobookChapter,
): Promise<void> {
  const current = await getActiveMobilePersistenceScope();
  if (current.scopeId !== ownerScope) return;
  publish(ownerScope, book, chapter);
}

export function reconcileMobileAudiobookTranscriptionTasks(
  ownerScope: string,
  book: AudiobookBook,
): boolean {
  let completed = false;
  for (const chapter of book.chapters) {
    const id = mobileAudiobookTranscriptionTaskId(book.id, chapter.track_id);
    if (
      ["preparing", "queued", "generating"].includes(chapter.transcript_status)
    ) {
      publish(ownerScope, book, chapter);
    } else {
      const removed = removeAudiobookBackgroundTask(ownerScope, id);
      completed ||=
        removed?.kind === "transcription" &&
        chapter.transcript_status === "ready";
    }
  }
  return completed;
}
