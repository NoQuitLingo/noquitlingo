import { useCallback, useEffect, useRef, useState } from "react";

import type { PodcastPlayerAdjustmentMode } from "./playerControls";

const AUTO_FOLD_DELAY_MS = 5000;

export function usePodcastPlayerAdjustment() {
  const [activeAdjustment, setActiveAdjustment] =
    useState<PodcastPlayerAdjustmentMode>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelAutoFold = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const collapseAdjustmentControl = useCallback(() => {
    cancelAutoFold();
    setActiveAdjustment(null);
  }, [cancelAutoFold]);

  const resetAdjustmentAutoFold = useCallback(() => {
    cancelAutoFold();
    timerRef.current = setTimeout(
      collapseAdjustmentControl,
      AUTO_FOLD_DELAY_MS,
    );
  }, [cancelAutoFold, collapseAdjustmentControl]);

  const expandAdjustmentControl = useCallback(
    (mode: Exclude<PodcastPlayerAdjustmentMode, null>) => {
      setActiveAdjustment(mode);
      resetAdjustmentAutoFold();
    },
    [resetAdjustmentAutoFold],
  );

  useEffect(() => cancelAutoFold, [cancelAutoFold]);

  return {
    activeAdjustment,
    expandAdjustmentControl,
    collapseAdjustmentControl,
    resetAdjustmentAutoFold,
  };
}
