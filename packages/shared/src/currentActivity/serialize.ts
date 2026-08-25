import { mergeCurrentActivityLimits } from "./limits";
import { sanitizeCurrentActivityValue } from "./sanitize";
import type {
  ActivitySnapshotV1,
  ActivityState,
  CurrentActivityContextV1,
  CurrentActivityLimits,
} from "./types";

function truncate(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, Math.max(0, maxChars - 1))}…`;
}

function boundState(
  state: ActivityState | undefined,
  limits: CurrentActivityLimits,
): ActivityState | undefined {
  if (!state) return undefined;
  if (state.type === "navigation") {
    return {
      ...state,
      continueItems: state.continueItems.slice(
        0,
        limits.dashboardContinueItems,
      ),
      sourcePreviews: state.sourcePreviews.slice(
        0,
        limits.dashboardSourcePreviews,
      ),
    };
  }
  if (state.type === "reading") {
    return {
      ...state,
      sentences: state.sentences.slice(0, limits.readingSentences),
      recentLookups: state.recentLookups?.slice(0, 3),
    };
  }
  if (state.type === "media") {
    return {
      ...state,
      surroundingSegments: state.surroundingSegments.slice(
        0,
        limits.mediaSegments,
      ),
      studyBasket: state.studyBasket
        ? {
            count: state.studyBasket.count,
            recentItems: state.studyBasket.recentItems.slice(0, 5),
          }
        : undefined,
    };
  }
  if (state.type === "podcast_playback") {
    return {
      ...state,
      queue: state.queue
        ? {
            ...state.queue,
            items: state.queue.items.slice(
              0,
              Math.min(8, limits.genericArrayItems),
            ),
          }
        : undefined,
      liveCaptions: state.liveCaptions
        ? {
            ...state.liveCaptions,
            recentText: state.liveCaptions.recentText?.slice(0, 5),
          }
        : undefined,
    };
  }
  return state;
}

function boundSnapshot(
  snapshot: ActivitySnapshotV1,
  limits: CurrentActivityLimits,
): ActivitySnapshotV1 {
  return {
    ...snapshot,
    state: boundState(snapshot.state, limits),
  };
}

function applyTextBudget<T>(value: T, maxTextChars: number): T {
  let remaining = Math.max(0, maxTextChars);
  const visit = (entry: unknown): unknown => {
    if (entry == null) return entry;
    if (typeof entry === "string") {
      const next = truncate(entry, remaining);
      remaining = Math.max(0, remaining - next.length);
      return next;
    }
    if (Array.isArray(entry)) return entry.map(visit);
    if (typeof entry === "object") {
      return Object.fromEntries(
        Object.entries(entry).map(([key, item]) => [key, visit(item)]),
      );
    }
    return entry;
  };
  return visit(value) as T;
}

/** Returns the same Consumer contract with tighter bounds; it does not create a second AI model. */
export function serializeCurrentActivityContext(
  context: CurrentActivityContextV1,
  limitsInput: Partial<CurrentActivityLimits> = {},
): CurrentActivityContextV1 {
  const limits = mergeCurrentActivityLimits(limitsInput);
  const bounded: CurrentActivityContextV1 = {
    ...context,
    ongoing: {
      primary: context.ongoing.primary
        ? boundSnapshot(context.ongoing.primary, limits)
        : undefined,
      companions: context.ongoing.companions
        .slice(0, limits.companions)
        .map((snapshot) => boundSnapshot(snapshot, limits)),
    },
    recent: context.recent.slice(0, limits.recentItems),
  };
  return applyTextBudget(
    sanitizeCurrentActivityValue<CurrentActivityContextV1>(bounded, {
      limits,
    }),
    limits.consumerTextChars,
  );
}
