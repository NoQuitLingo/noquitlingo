import { logVocabularyLookup } from "./learningStateAdapter";

function createClientMutationId(prefix: string): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi?.randomUUID) {
    return `${prefix}_${cryptoApi.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2)}`;
}

export async function recordDesktopLocalLookupEvent({
  sourceType,
  sourceId,
  word,
  contextSentence,
  sourceTitle,
  chapterTitle,
  sentenceIndex = -1,
}: {
  sourceType: string;
  sourceId: string;
  word: string;
  contextSentence: string;
  sourceTitle?: string | null;
  chapterTitle?: string | null;
  sentenceIndex?: number;
}): Promise<boolean> {
  const event = await logVocabularyLookup({
    clientMutationId: createClientMutationId("lookup_event"),
    source_type: sourceType,
    source_id: sourceId,
    word,
    context_sentence: contextSentence,
    ...(sourceTitle ? { source_title: sourceTitle } : {}),
    ...(chapterTitle ? { chapter_title: chapterTitle } : {}),
    sentence_index: sentenceIndex,
  });
  return event.status === "logged" || event.status === "duplicate_skipped";
}
