import type {
  ContentAnnotation,
  createContentAnnotation,
  deleteContentAnnotation,
  getContentAnnotations,
} from "../../api/contentAnnotations";

type AnnotationApiMocks = {
  getContentAnnotations: typeof getContentAnnotations;
  createContentAnnotation: typeof createContentAnnotation;
  deleteContentAnnotation: typeof deleteContentAnnotation;
};
type Projection = { items: ContentAnnotation[]; mutationSequence: number };
const projections = new Map<string, Projection>();

export function clearPdfAnnotationApiTestState() {
  projections.clear();
}

function projection(sourceId: string, revision: string | null | undefined) {
  const key = JSON.stringify([sourceId, revision]);
  let state = projections.get(key);
  if (!state) {
    state = { items: [], mutationSequence: 0 };
    projections.set(key, state);
  }
  return state;
}

// Keep the original mocks observable, but model their successful writes as
// durable commits that the reader must subsequently observe through local reads.
export function createPdfAnnotationApiTestAdapter(
  mocks: AnnotationApiMocks,
): AnnotationApiMocks {
  return {
    async getContentAnnotations(sourceType, sourceId, revision, options) {
      const state = projection(sourceId, revision);
      const sequence = state.mutationSequence;
      const result = await mocks.getContentAnnotations(
        sourceType,
        sourceId,
        revision,
        options,
      );
      if (
        state.mutationSequence === sequence &&
        !(options?.localOnly && sequence > 0)
      ) {
        state.items = [...result.items];
      }
      // A queued pre-commit reply (or a static local read mock) cannot erase a
      // later commit. Rejected reads still reject without changing this state.
      return { ...result, items: [...state.items] };
    },
    async createContentAnnotation(payload, clientId) {
      const state = projection(payload.source_id, payload.document_revision);
      const created = await mocks.createContentAnnotation(payload, clientId);
      state.mutationSequence++;
      const index = state.items.findIndex(
        (item) =>
          item.id === created.id ||
          (created.client_id != null && item.client_id === created.client_id),
      );
      state.items =
        index < 0
          ? [...state.items, created]
          : state.items.map((item, position) =>
              position === index ? created : item,
            );
      return created;
    },
    async deleteContentAnnotation(id, revision, sourceId) {
      const state = projection(sourceId, revision);
      const result = await mocks.deleteContentAnnotation(
        id,
        revision,
        sourceId,
      );
      state.mutationSequence++;
      state.items = state.items.filter((item) => item.id !== id);
      return result;
    },
  };
}
