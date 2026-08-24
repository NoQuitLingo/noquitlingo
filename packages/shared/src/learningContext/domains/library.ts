import type { LearningContextResourceRef } from "../types";
import { createDomainContextEvent } from "./eventFactory";

interface LibraryItemOpenedInput {
  sourceId: string;
  surfaceId?: string;
  resource: LearningContextResourceRef;
  librarySource?: {
    id?: string;
    title?: string;
    type?: string;
  };
  mode?: string;
  observedAt?: string;
  id?: string;
}

export const libraryContext = {
  events: {
    itemOpened(input: LibraryItemOpenedInput) {
      return createDomainContextEvent({
        id: input.id,
        type: "library.item_opened.v1",
        domain: "library",
        observedAt: input.observedAt,
        sourceId: input.sourceId,
        surfaceId: input.surfaceId,
        resource: input.resource,
        payload: {
          librarySource: input.librarySource,
          mode: input.mode?.trim() || undefined,
        },
      });
    },
  },
} as const;
