import type { ActivityResourceRef } from "../types";
import { defineActivityDomain } from "./definition";
import { publishDomainActivityFact } from "./factFactory";

export const libraryActivityDefinition = defineActivityDomain({
  domain: "library",
  facts: {
    itemOpened: {
      type: "library.item_opened.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "identifier_only",
      test: "item fact follows actual navigation/open",
    },
  },
} as const);

export const libraryActivity = {
  itemOpened(input: {
    sourceId: string;
    resource: ActivityResourceRef;
    librarySource?: { id?: string; title?: string; type?: string };
    mode?: string;
    occurredAt?: string;
    id?: string;
  }) {
    return publishDomainActivityFact({
      definition: libraryActivityDefinition.facts.itemOpened,
      domain: "library",
      sourceId: input.sourceId,
      resource: input.resource,
      occurredAt: input.occurredAt,
      id: input.id,
      payload: {
        librarySource: input.librarySource,
        mode: input.mode?.trim() || undefined,
      },
    });
  },
} as const;
