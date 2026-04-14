import { useMemo } from "react";

type TimerId = ReturnType<typeof setTimeout>;

type PressEventLike = {
  button?: number;
};

type ClickEventLike = {
  preventDefault?: () => void;
  stopPropagation?: () => void;
};

export type TranscriptLongPressBindings = {
  onClick: (event?: ClickEventLike) => void;
  onPointerDown: (event?: PressEventLike) => void;
  onPointerUp: () => void;
  onPointerLeave: () => void;
  onPointerCancel: () => void;
};

export type TranscriptLongPressOptions = {
  onClick: () => void;
  onLongPress?: () => void;
  thresholdMs?: number;
};

export function createTranscriptLongPressController({
  onClick,
  onLongPress,
  thresholdMs = 450,
}: TranscriptLongPressOptions): TranscriptLongPressBindings {
  let longPressTimer: TimerId | null = null;
  let suppressNextClick = false;

  const clearLongPressTimer = () => {
    if (longPressTimer !== null) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
  };

  return {
    onClick(event) {
      if (suppressNextClick) {
        suppressNextClick = false;
        event?.preventDefault?.();
        event?.stopPropagation?.();
        return;
      }

      onClick();
    },
    onPointerDown(event) {
      if (!onLongPress) {
        return;
      }

      if (event?.button !== undefined && event.button !== 0) {
        return;
      }

      clearLongPressTimer();
      longPressTimer = setTimeout(() => {
        longPressTimer = null;
        suppressNextClick = true;
        onLongPress();
      }, thresholdMs);
    },
    onPointerUp() {
      clearLongPressTimer();
    },
    onPointerLeave() {
      clearLongPressTimer();
    },
    onPointerCancel() {
      clearLongPressTimer();
    },
  };
}

export function useTranscriptLongPress(
  options: TranscriptLongPressOptions,
): TranscriptLongPressBindings {
  return useMemo(() => createTranscriptLongPressController(options), [options]);
}
