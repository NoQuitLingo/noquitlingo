import { reviewApi, type SetLexicalMasteryRequest } from "@noquitlingo/api";
import { setLexicalMastery as requestLexicalMastery } from "../api/client";
export {
  getVocabularyLookupLogs,
  deleteVocabularyLookup,
  type VocabularyLookupLogItem,
  type DeleteVocabularyLookupResponse as VocabularyDeleteResponse,
} from "../api/client";

type RuntimeSettingsSnapshot = Record<string, unknown> & {
  desktopRuntimeMode?: string;
};

export interface ReviewQueueItem {
  id: number;
  source_id: string;
  sentence_index: number;
  sentence_text: string;
  highlighted_items?: string[];
  difficulty_type: string;
  due_at: string;
  enrolled_at: string;
  is_first_review: boolean;
}

export interface ReviewQueueResponse {
  items: ReviewQueueItem[];
  count: number;
}

export type LexicalMasteryRequest = SetLexicalMasteryRequest;

export async function setLexicalMastery(
  payload: LexicalMasteryRequest,
  settings?: RuntimeSettingsSnapshot | null,
): Promise<unknown> {
  void settings;
  return requestLexicalMastery(payload);
}

export async function getReviewQueue(
  limit = 20,
  settings?: RuntimeSettingsSnapshot | null,
): Promise<ReviewQueueResponse> {
  void settings;
  return reviewApi.getQueue(limit);
}
