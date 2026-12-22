import {
  identifyLexicalItem,
  isLearningLanguage,
  type LexicalIdentity,
} from "@noquitlingo/language-core";
import { ApiError, apiPut, authService } from "../auth";
import { publishApiMutation } from "../apiMutations";
import { createUsageIdempotencyKey } from "../usageErrors";
import type { components } from "../schema";

export type ReadingMasteryTarget =
  components["schemas"]["ReadingMasteryTarget"];

export type SetLexicalMasteryRequest =
  components["schemas"]["LexicalMasteryRequest"];
export type LexicalMasteryResponse =
  components["schemas"]["LexicalMasteryResponse"];

export function lexicalMasteryIdentity(input: SetLexicalMasteryRequest) {
  if (
    !isLearningLanguage(input?.learning_language) ||
    typeof input.text !== "string" ||
    !input.text ||
    [...input.text].length > 2048 ||
    typeof input.mastered !== "boolean" ||
    (input.operation_id != null &&
      !/^[a-zA-Z0-9:_-]{1,200}$/.test(input.operation_id)) ||
    (input.mastered && input.reading_target)
  )
    return;
  const locator = input.reading_target;
  if (
    locator &&
    (!Number.isSafeInteger(locator.sentence_index) ||
      locator.sentence_index < 0 ||
      typeof locator.source_id !== "string" ||
      !locator.source_id ||
      locator.source_id.length > 512 ||
      typeof locator.content_revision !== "string" ||
      !locator.content_revision ||
      locator.content_revision.length > 256 ||
      typeof locator.sentence_text !== "string" ||
      !locator.sentence_text ||
      [...locator.sentence_text].length > 12000)
  )
    return;
  try {
    const identity = identifyLexicalItem(input.text, input.learning_language);
    if (identity.itemType === input.item_type) return identity;
  } catch {
    // Blank after canonicalization.
  }
}

export function matchesLexicalMasteryReceipt(
  result: LexicalMasteryResponse,
  operationId: string,
  identity: LexicalIdentity,
  mastered: boolean,
) {
  return (
    result?.operation_id === operationId &&
    result.learning_language === identity.learningLanguage &&
    result.item_type === identity.itemType &&
    result.canonical_text === identity.canonicalText &&
    result.mastered === mastered
  );
}

let localMastery:
  | ((payload: SetLexicalMasteryRequest) => Promise<LexicalMasteryResponse>)
  | undefined;
export function bindLocalLexicalMastery(
  writer: NonNullable<typeof localMastery>,
) {
  localMastery = writer;
  return () => {
    if (localMastery === writer) localMastery = undefined;
  };
}

export const lexicalMasteryApi = {
  async set(
    payload: SetLexicalMasteryRequest,
  ): Promise<LexicalMasteryResponse> {
    if (localMastery) return localMastery(payload);
    const identity = lexicalMasteryIdentity(payload);
    if (!identity) throw new ApiError(422, "learning_item_invalid");
    const operationId = payload.operation_id ?? createUsageIdempotencyKey();
    const current = authService.captureRuntimeGuard();
    const scope = authService.getSessionScope();
    const intent = {
      ...payload,
      operation_id: operationId,
      ...(payload.reading_target && {
        reading_target: { ...payload.reading_target },
      }),
    };
    const receipt = await apiPut<LexicalMasteryResponse>(
      "/api/vocabulary/mastery",
      intent,
      { mutationNotification: "none" },
    );
    if (
      !current() ||
      !matchesLexicalMasteryReceipt(
        receipt,
        operationId,
        identity,
        intent.mastered,
      )
    )
      throw new ApiError(502, "learning_mastery_receipt_invalid");
    publishApiMutation(scope, "PUT", "/api/vocabulary/mastery");
    return receipt;
  },
};
