import {
  WORDWISE_CONTROLLER_TRACE_STAGES,
  type ReadingWordWiseTrace,
} from "@noquitlingo/shared";

export const WORDWISE_TRACE_ENABLED =
  process.env.EXPO_PUBLIC_WORDWISE_TRACE === "true";

const mobileStages = [
  "marker-tap",
  "marker-rejected",
  "mastery-in-flight",
  "keep-learning-declined",
  "marker-failed",
  "marker-stale",
  "lookup-start",
  "lookup-confirmed",
  "lookup-unconfirmed",
  "lookup-failed",
  "lookup-skipped",
  "native-known-filter",
  "native-no-span",
  "native-row-pending",
  "native-no-token-ref",
  "native-measure-start",
  "native-no-token-rect",
  "native-token-measured",
  "native-probe-measured",
  "native-probe-invalid",
  "native-label-layout",
  "native-label-zero-size",
] as const;
const allowed = new Set<string>([
  ...WORDWISE_CONTROLLER_TRACE_STAGES,
  ...mobileStages,
]);
const MAX_EVENTS = 256;
let eventCount = 0;
let nextId = 0;

export type MobileWordWiseTraceStage = (typeof mobileStages)[number];
export interface MobileWordWiseTrace extends ReadingWordWiseTrace {
  record: (
    stage:
      Parameters<ReadingWordWiseTrace["record"]>[0] | MobileWordWiseTraceStage,
    httpStatus?: number,
  ) => void;
}

let latest: MobileWordWiseTrace | undefined;

/** Local logs only. Never pass text, target keys, or request/response objects. */
export function startWordWiseTrace(sentenceIndex: number) {
  if (
    !WORDWISE_TRACE_ENABLED ||
    eventCount >= MAX_EVENTS ||
    !Number.isSafeInteger(sentenceIndex) ||
    sentenceIndex < 0
  )
    return;
  const id = ++nextId;
  const start = Date.now();
  const seen = new Set<string>();
  const trace: MobileWordWiseTrace = {
    id,
    sentenceIndex,
    record(stage, httpStatus) {
      if (eventCount >= MAX_EVENTS || !allowed.has(stage) || seen.has(stage))
        return;
      seen.add(stage);
      eventCount += 1;
      try {
        const wallMs = Date.now();
        console.info(
          "[NoQuitLingoWordWise]",
          JSON.stringify({
            attempt: id,
            sentenceIndex,
            stage,
            wallMs,
            elapsedMs: Math.max(0, wallMs - start),
            ...(typeof httpStatus === "number" &&
            Number.isInteger(httpStatus) &&
            httpStatus >= 100 &&
            httpStatus <= 599
              ? { httpStatus }
              : {}),
          }),
        );
      } catch {
        // An unavailable diagnostic sink must never affect Reading.
      }
    },
  };
  latest = trace;
  trace.record("marker-tap");
  return trace;
}

export function recordWordWisePlacement(
  id: number | undefined,
  stage: MobileWordWiseTraceStage,
) {
  if (latest && latest.id === id) latest.record(stage);
}
