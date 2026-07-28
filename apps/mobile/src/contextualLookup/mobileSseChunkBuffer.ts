export const MOBILE_SSE_CHUNK_FLUSH_MS = 30;
export const MOBILE_SSE_MAX_CHARS_PER_FLUSH = 64;

export interface MobileSseChunkBufferHandlers {
  isCurrent(): boolean;
  onChunk(text: string): void;
}

/**
 * Coalesces tiny native SSE events while still draining fast completed
 * responses progressively. The caller owns completion and transport state.
 */
export function createBufferedMobileChunkDispatcher(
  handlers: MobileSseChunkBufferHandlers,
  flushMs = MOBILE_SSE_CHUNK_FLUSH_MS,
) {
  let pendingText = "";
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let onDrained: (() => void) | null = null;

  const clearFlushTimer = () => {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
  };

  const finishDrain = () => {
    const callback = onDrained;
    onDrained = null;
    callback?.();
  };

  const flushAllPending = () => {
    if (pendingText) {
      const text = pendingText;
      pendingText = "";
      if (handlers.isCurrent()) handlers.onChunk(text);
    }
    finishDrain();
  };

  const flushNow = () => {
    clearFlushTimer();
    flushAllPending();
  };

  const scheduleFlush = () => {
    if (flushTimer) return;
    if (flushMs <= 0) {
      flushNow();
      return;
    }
    flushTimer = setTimeout(() => {
      flushTimer = null;
      if (!pendingText) {
        finishDrain();
        return;
      }
      const text = pendingText.slice(0, MOBILE_SSE_MAX_CHARS_PER_FLUSH);
      pendingText = pendingText.slice(MOBILE_SSE_MAX_CHARS_PER_FLUSH);
      if (handlers.isCurrent()) handlers.onChunk(text);
      if (pendingText) scheduleFlush();
      else finishDrain();
    }, flushMs);
  };

  return {
    push(text: string) {
      if (!text) return;
      pendingText += text;
      scheduleFlush();
    },
    flushNow,
    finish(callback: () => void) {
      onDrained = callback;
      if (!pendingText) {
        clearFlushTimer();
        finishDrain();
        return;
      }
      scheduleFlush();
    },
    cancel() {
      clearFlushTimer();
      pendingText = "";
      onDrained = null;
    },
  };
}
