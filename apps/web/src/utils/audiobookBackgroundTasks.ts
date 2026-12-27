import {
  authService,
  type AudiobookBook,
  type AudiobookChapter,
} from "@noquitlingo/api";
import {
  removeAudiobookBackgroundTask,
  upsertAudiobookBackgroundTask,
} from "@noquitlingo/shared/current-activity";

export function audiobookTranscriptionTaskId(bookId: string, trackId: string) {
  return `transcription:${bookId}:${trackId}`;
}

function activityPlatform() {
  return typeof window !== "undefined" && window.noQuitLingoDesktop
    ? ("desktop" as const)
    : ("web" as const);
}

function register(
  ownerScope: string,
  book: Pick<AudiobookBook, "id" | "title">,
  chapter: AudiobookChapter,
) {
  const status = chapter.transcript_status;
  if (!["preparing", "queued", "generating"].includes(status)) return;
  upsertAudiobookBackgroundTask({
    id: audiobookTranscriptionTaskId(book.id, chapter.track_id),
    ownerScope,
    kind: "transcription",
    platform: activityPlatform(),
    sourceId: "web:audiobook-transcription",
    resource: {
      type: "audiobook_chapter",
      id: chapter.track_id,
      title: chapter.title,
      sourceId: book.id,
      sourceTitle: book.title,
    },
    stage: status === "generating" ? "transcribing" : "queued",
  });
}

export function registerAudiobookTranscriptionTask(input: {
  book: Pick<AudiobookBook, "id" | "title">;
  chapter: AudiobookChapter;
  ownerScope?: string | null;
}): void {
  const ownerScope = input.ownerScope ?? authService.getSessionScope();
  if (!ownerScope || authService.getSessionScope() !== ownerScope) return;
  register(ownerScope, input.book, {
    ...input.chapter,
    transcript_status:
      input.chapter.transcript_status === "generating"
        ? "generating"
        : "queued",
  });
}

export function reconcileAudiobookTranscriptionTasks(
  book: AudiobookBook,
  ownerScope = authService.getSessionScope(),
): boolean {
  if (!ownerScope) return false;
  let completed = false;
  for (const chapter of book.chapters) {
    const taskId = audiobookTranscriptionTaskId(book.id, chapter.track_id);
    if (
      ["preparing", "queued", "generating"].includes(chapter.transcript_status)
    ) {
      register(ownerScope, book, chapter);
    } else {
      const removed = removeAudiobookBackgroundTask(ownerScope, taskId);
      completed ||=
        removed?.kind === "transcription" &&
        chapter.transcript_status === "ready";
    }
  }
  return completed;
}
