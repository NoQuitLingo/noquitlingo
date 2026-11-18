import {
  ApiError,
  apiErrorFromResponse,
  dictionaryApi,
  isUsageErrorCode,
  runWithRequestDeadline,
  safeUsageParams,
  type FetchImplementation,
  type StandaloneLookupExplainRequest,
  type StandaloneLookupExplainResponse,
} from "@lumoralingo/api";

const STREAM_WORK_BUDGET_MS = 8;
const STREAM_READS_PER_TURN = 32;

const aborted = () => {
  const error = new Error("Explanation retired.");
  error.name = "AbortError";
  return error;
};

/** Native streaming fetch, with one UI update per frame and no word-rate cap.
 * The short brief publishes once on completion; detail displays live deltas. */
export function streamStandaloneExplanation(
  payload: StandaloneLookupExplainRequest,
  signal: AbortSignal,
  isCurrent: () => boolean,
  onChunk: (text: string) => void,
): Promise<StandaloneLookupExplainResponse> {
  return runWithRequestDeadline(
    async (requestSignal) => {
      const { fetch } = await import("expo/fetch");
      const response = await dictionaryApi.streamExplanation(
        payload,
        { signal: requestSignal, isCurrent },
        fetch as unknown as FetchImplementation,
      );
      if (!response.ok)
        throw await apiErrorFromResponse(response, "Explanation failed.");
      if (
        !response.headers.get("content-type")?.includes("text/event-stream") ||
        !response.body?.getReader
      )
        throw new Error("Explanation streaming is unavailable.");

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let text = "";
      let done = false;
      let frame: number | undefined;
      let workSinceYieldMs = 0;
      let readsSinceYield = 0;
      let workCheckpoint = performance.now();
      // Drain ready data in bounded work slices, not one chunk per timer turn.
      // Native I/O waits do not count as JS work; the read bound also prevents
      // a long chain of already-resolved reads from starving Back or rendering.
      const yieldIfBusy = () => {
        const now = performance.now();
        workSinceYieldMs += now - workCheckpoint;
        workCheckpoint = now;
        if (
          workSinceYieldMs < STREAM_WORK_BUDGET_MS &&
          readsSinceYield < STREAM_READS_PER_TURN
        )
          return;
        return new Promise<void>((resolve) => {
          setTimeout(() => {
            workSinceYieldMs = 0;
            readsSinceYield = 0;
            workCheckpoint = performance.now();
            resolve();
          }, 0);
        });
      };
      const current = () => !requestSignal.aborted && isCurrent();
      const flush = () => {
        frame = undefined;
        if (payload.stage === "detail" && current()) onChunk(text);
      };
      const queuePublish = () => {
        if (payload.stage === "detail" && frame === undefined)
          frame = requestAnimationFrame(flush);
      };
      const cancelReader = () => {
        // Cancellation must never make navigation await an unfinished body read.
        try {
          void reader.cancel().catch(() => {});
        } catch {
          // Some native readers can already be detached when abort is delivered.
        }
      };
      requestSignal.addEventListener("abort", cancelReader, { once: true });
      try {
        while (!done) {
          if (!current()) throw aborted();
          const chunk = await reader.read();
          if (!current()) throw aborted();
          workCheckpoint = performance.now();
          readsSinceYield++;
          buffer = (
            buffer + decoder.decode(chunk.value, { stream: !chunk.done })
          ).replace(/\r\n/g, "\n");
          let processed = 0;
          let boundary: number;
          while (!done && (boundary = buffer.indexOf("\n\n")) >= 0) {
            const eventText = buffer
              .slice(0, boundary)
              .split("\n")
              .filter((line) => line.startsWith("data:"))
              .map((line) => line.slice(5).trimStart())
              .join("\n");
            buffer = buffer.slice(boundary + 2);
            if (!eventText) continue;
            if (eventText.length > 65_536)
              throw new Error("Invalid explanation event.");
            let event: Record<string, unknown>;
            try {
              event = JSON.parse(eventText);
            } catch {
              throw new Error("Invalid explanation event.");
            }
            if (!event || typeof event !== "object")
              throw new Error("Invalid explanation event.");
            if (event.type === "chunk") {
              if (
                typeof event.content !== "string" ||
                text.length + event.content.length > 12_000
              )
                throw new Error("Invalid explanation content.");
              text += event.content;
              queuePublish();
            } else if (event.type === "done") {
              done = true;
            } else if (event.type === "error") {
              const code = typeof event.code === "string" ? event.code : "";
              throw new ApiError(
                isUsageErrorCode(code) ? 429 : 503,
                "Explanation failed.",
                undefined,
                {
                  code,
                  params: isUsageErrorCode(code)
                    ? safeUsageParams(event.params)
                    : {},
                  retryable: event.retryable === true,
                },
              );
            } else {
              throw new Error("Invalid explanation event.");
            }
            if (++processed % 64 === 0 && !done) {
              const pause = yieldIfBusy();
              if (pause) await pause;
              if (!current()) throw aborted();
            }
          }
          if (buffer.length > 65_536)
            throw new Error("Invalid explanation stream.");
          if (chunk.done && !done)
            throw new Error("Explanation stream ended before completion.");
          if (!done) {
            const pause = yieldIfBusy();
            if (pause) await pause;
          }
        }
        if (!current()) throw aborted();
        if (!text.trim()) throw new Error("Empty explanation.");
        if (frame !== undefined) cancelAnimationFrame(frame);
        flush();
        return { stage: payload.stage, explanation: text.trim() };
      } finally {
        if (frame !== undefined) cancelAnimationFrame(frame);
        requestSignal.removeEventListener("abort", cancelReader);
        cancelReader();
        try {
          reader.releaseLock();
        } catch {
          /* A cancelled read may still settle. */
        }
      }
    },
    70_000,
    signal,
  );
}
