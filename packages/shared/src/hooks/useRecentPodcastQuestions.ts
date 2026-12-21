import type { PodcastRecentQuestionRequest } from "@lumoralingo/api";
import type { ContextualLookupStreamHandlers } from "../contextualLookup/contracts";
import { useFollowUpConversation } from "../contextualLookup/useContextualLookupConversation";
import type { ExplanationLocale } from "../language/explanationLanguage";
import type { RecentPodcastSegment } from "./usePodcastRecentTranscription";

export type RecentPodcastQuestionClient = {
  streamTurn(
    request: PodcastRecentQuestionRequest,
    handlers: ContextualLookupStreamHandlers,
  ): () => void;
};

export function useRecentPodcastQuestions({
  segment,
  client,
  learningLanguage,
  explanationLocale,
}: {
  segment: RecentPodcastSegment | null;
  client: RecentPodcastQuestionClient;
  learningLanguage: PodcastRecentQuestionRequest["learning_language"] | null;
  explanationLocale: ExplanationLocale;
}) {
  return useFollowUpConversation({
    session: segment ? { key: segment.captureId, sceneKind: "podcast" } : null,
    ready: Boolean(segment?.transcript),
    streamClient:
      segment && learningLanguage
        ? {
            streamTurn(turn, handlers) {
              return client.streamTurn(
                {
                  capture_id: segment.captureId,
                  start_seconds: segment.startSeconds,
                  end_seconds: segment.endSeconds,
                  transcript: segment.transcript,
                  learning_language: learningLanguage,
                  explanation_locale: explanationLocale,
                  ...turn,
                },
                handlers,
              );
            },
          }
        : undefined,
  });
}
