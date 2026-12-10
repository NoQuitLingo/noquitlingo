import { useCallback, useEffect, useRef, useState } from "react";

type Viewport = { contentHeight: number; viewportHeight: number; offsetY: number };
const END_TOLERANCE = 32; // CSS pixels on Web, layout points on native.

export function useAssistantHistoryScroll(hasRows: boolean, scrollToEnd: () => void) {
  const following = useRef(true);
  const lastOffset = useRef(0);
  const [showJump, setShowJump] = useState(false);

  useEffect(() => {
    if (!hasRows) {
      following.current = true;
      lastOffset.current = 0;
      setShowJump(false);
    }
  }, [hasRows]);

  const measure = useCallback((source: "scroll" | "layout", { contentHeight, viewportHeight, offsetY }: Viewport) => {
    if (!hasRows || viewportHeight <= 0) return;
    const end = Math.max(0, contentHeight - viewportHeight);
    const offset = Math.max(0, Math.min(offsetY, end)); // Ignore elastic overscroll at either edge.
    const movedBack = offset < lastOffset.current;
    lastOffset.current = offset;
    const away = end - offset > END_TOLERANCE;

    if (following.current) {
      if (source === "layout") {
        if (offset < end) scrollToEnd();
        return;
      }
      // Growing content or a pending scroll-to-end isn't a scroll toward older turns.
      if (away && !movedBack) return;
    }
    following.current = !away;
    setShowJump(away);
  }, [hasRows, scrollToEnd]);

  const inspect = useCallback(() => {
    if (hasRows) following.current = false; // Let the expanded row lay out before measuring the gap.
  }, [hasRows]);

  const jumpToLatest = () => {
    following.current = true;
    setShowJump(false);
    scrollToEnd();
  };
  return { measure, inspect, jumpToLatest, showJump: hasRows && showJump };
}
