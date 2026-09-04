export const MOBILE_SSE_CHUNK_FLUSH_MS = 30;

export interface MobileSseChunkBufferHandlers {
  isCurrent(): boolean;
  onChunk(text: string): void;
}

/**
 * Coalesces tiny native SSE events into at most one UI update per flush window.
 * Draining the whole window avoids building a timer-driven render backlog when
 * a provider or cache delivers text faster than React Native can commit it.
 * The caller owns completion and transport state.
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
      flushAllPending();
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
