import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type SetStateAction,
} from "react";
import type { MouseEvent as ReactMouseEvent, UIEvent, WheelEvent } from "react";

interface UseDiscoverDeckLoopParams {
  filteredDiscoverItemsLength: number;
  filteredDiscoverItems: unknown[];
  isDiscoverMode: boolean;
  isMobileDiscoverLayout: boolean;
  isInteractiveDragTarget: (target: EventTarget | null) => boolean;
}

export function useDiscoverDeckLoop({
  filteredDiscoverItemsLength,
  filteredDiscoverItems,
  isDiscoverMode,
  isMobileDiscoverLayout,
  isInteractiveDragTarget,
}: UseDiscoverDeckLoopParams) {
  const [isMobileDiscoverSearchCollapsed, setMobileDiscoverSearchCollapsed] =
    useState(false);
  const isMobileDiscoverSearchCollapsedRef = useRef(false);

  const discoverDeckRef = useRef<HTMLDivElement | null>(null);
  const discoverDeckItemExtentRef = useRef(0);
  const discoverDeckLastScrollTopRef = useRef(0);
  const discoverDeckTouchIntentRef = useRef(false);
  const discoverDeckDragRef = useRef({
    active: false,
    lastX: 0,
  });

  const setIsMobileDiscoverSearchCollapsed = useCallback(
    (next: SetStateAction<boolean>) => {
      const nextValue =
        typeof next === "function"
          ? (next as (current: boolean) => boolean)(
              isMobileDiscoverSearchCollapsedRef.current,
            )
          : next;
      isMobileDiscoverSearchCollapsedRef.current = nextValue;
      if (!nextValue) {
        discoverDeckTouchIntentRef.current = false;
        discoverDeckLastScrollTopRef.current =
          discoverDeckRef.current?.scrollTop ?? 0;
      }
      setMobileDiscoverSearchCollapsed(nextValue);
    },
    [],
  );

  const measureDiscoverDeckItemExtent = useCallback(() => {
    const container = discoverDeckRef.current;
    if (!container || typeof window === "undefined") {
      return 0;
    }

    const firstCard = container.querySelector<HTMLElement>(
      "[data-discover-loop-card='true']",
    );
    if (!firstCard) {
      return 0;
    }

    const computedStyle = window.getComputedStyle(container);
    const gapRaw = isMobileDiscoverLayout
      ? computedStyle.rowGap || computedStyle.gap
      : computedStyle.columnGap || computedStyle.gap;
    const parsedGap = Number.parseFloat(gapRaw || "0");
    const gap = Number.isFinite(parsedGap) ? parsedGap : 0;
    const cardSize = isMobileDiscoverLayout
      ? firstCard.getBoundingClientRect().height
      : firstCard.getBoundingClientRect().width;
    const extent = cardSize + gap;
    discoverDeckItemExtentRef.current = extent;
    return extent;
  }, [isMobileDiscoverLayout]);

  const normalizeDiscoverDeckOffset = useCallback(
    (offset: number, loopSpan: number) => {
      if (!Number.isFinite(offset) || loopSpan <= 0) {
        return offset;
      }

      let normalized = offset;
      while (normalized < loopSpan * 0.25) {
        normalized += loopSpan;
      }
      while (normalized > loopSpan * 1.75) {
        normalized -= loopSpan;
      }
      return normalized;
    },
    [],
  );

  const handleDiscoverDeckLoop = useCallback(() => {
    const container = discoverDeckRef.current;
    if (!container || filteredDiscoverItemsLength <= 1) {
      return;
    }
    if (!isMobileDiscoverLayout && discoverDeckDragRef.current.active) {
      return;
    }

    const extent =
      discoverDeckItemExtentRef.current > 0
        ? discoverDeckItemExtentRef.current
        : measureDiscoverDeckItemExtent();
    if (extent <= 0) {
      return;
    }

    const loopSpan = extent * filteredDiscoverItemsLength;
    if (loopSpan <= 0) {
      return;
    }

    if (isMobileDiscoverLayout) {
      const offset = container.scrollTop;
      const normalized = normalizeDiscoverDeckOffset(offset, loopSpan);
      if (Math.abs(normalized - offset) > 0.5) {
        container.scrollTop = normalized;
      }
      return;
    }

    const offset = container.scrollLeft;
    const normalized = normalizeDiscoverDeckOffset(offset, loopSpan);
    if (Math.abs(normalized - offset) > 0.5) {
      container.scrollLeft = normalized;
    }
  }, [
    filteredDiscoverItemsLength,
    isMobileDiscoverLayout,
    measureDiscoverDeckItemExtent,
    normalizeDiscoverDeckOffset,
  ]);

  const handleDiscoverDeckScroll = useCallback(
    (event: UIEvent<HTMLDivElement>) => {
      handleDiscoverDeckLoop();
      if (!isDiscoverMode || !isMobileDiscoverLayout) {
        return;
      }

      const nextTop = event.currentTarget.scrollTop;
      const prevTop = discoverDeckLastScrollTopRef.current;
      discoverDeckLastScrollTopRef.current = nextTop;

      if (!discoverDeckTouchIntentRef.current) {
        return;
      }

      if (Math.abs(nextTop - prevTop) < 4) {
        return;
      }

      setIsMobileDiscoverSearchCollapsed(true);
    },
    [
      handleDiscoverDeckLoop,
      isDiscoverMode,
      isMobileDiscoverLayout,
      setIsMobileDiscoverSearchCollapsed,
    ],
  );

  const handleDiscoverDeckWheel = useCallback(
    (event: WheelEvent<HTMLDivElement>) => {
      if (isMobileDiscoverLayout) {
        return;
      }

      const horizontalIntent = Math.abs(event.deltaX) > Math.abs(event.deltaY);
      if (horizontalIntent) {
        return;
      }

      event.preventDefault();
      event.currentTarget.scrollLeft += event.deltaY;
    },
    [isMobileDiscoverLayout],
  );

  const handleDiscoverDeckMouseDown = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (isMobileDiscoverLayout) {
        return;
      }
      if (event.button !== 0) {
        return;
      }
      if (isInteractiveDragTarget(event.target)) {
        return;
      }

      const container = discoverDeckRef.current;
      if (!container) {
        return;
      }

      discoverDeckDragRef.current = {
        active: true,
        lastX: event.clientX,
      };
      container.classList.add("cursor-grabbing");
      event.preventDefault();
    },
    [isInteractiveDragTarget, isMobileDiscoverLayout],
  );

  useEffect(() => {
    if (isMobileDiscoverLayout || typeof window === "undefined") {
      return;
    }

    const handleMouseMove = (event: globalThis.MouseEvent) => {
      const dragState = discoverDeckDragRef.current;
      if (!dragState.active) {
        return;
      }
      const container = discoverDeckRef.current;
      if (!container) {
        return;
      }

      const deltaX = event.clientX - dragState.lastX;
      dragState.lastX = event.clientX;
      container.scrollLeft -= deltaX;

      if (filteredDiscoverItemsLength > 1) {
        const extent =
          discoverDeckItemExtentRef.current > 0
            ? discoverDeckItemExtentRef.current
            : measureDiscoverDeckItemExtent();
        if (extent > 0) {
          const loopSpan = extent * filteredDiscoverItemsLength;
          const normalized = normalizeDiscoverDeckOffset(
            container.scrollLeft,
            loopSpan,
          );
          if (Math.abs(normalized - container.scrollLeft) > 0.5) {
            container.scrollLeft = normalized;
          }
        }
      }

      event.preventDefault();
    };

    const endDrag = () => {
      if (!discoverDeckDragRef.current.active) {
        return;
      }
      discoverDeckDragRef.current = {
        active: false,
        lastX: 0,
      };
      const container = discoverDeckRef.current;
      container?.classList.remove("cursor-grabbing");
      handleDiscoverDeckLoop();
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", endDrag);
    window.addEventListener("blur", endDrag);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", endDrag);
      window.removeEventListener("blur", endDrag);
    };
  }, [
    filteredDiscoverItemsLength,
    handleDiscoverDeckLoop,
    isMobileDiscoverLayout,
    measureDiscoverDeckItemExtent,
    normalizeDiscoverDeckOffset,
  ]);

  useEffect(() => {
    if (!isDiscoverMode || typeof window === "undefined") {
      return;
    }

    const container = discoverDeckRef.current;
    if (!container || filteredDiscoverItemsLength <= 1) {
      discoverDeckItemExtentRef.current = 0;
      if (container) {
        if (isMobileDiscoverLayout) {
          container.scrollTop = 0;
        } else {
          container.scrollLeft = 0;
        }
      }
      return;
    }

    const frameId = window.requestAnimationFrame(() => {
      const extent = measureDiscoverDeckItemExtent();
      if (extent <= 0) {
        return;
      }
      const loopSpan = extent * filteredDiscoverItemsLength;
      const initialOffset = extent * filteredDiscoverItemsLength;
      if (isMobileDiscoverLayout) {
        container.scrollTop = normalizeDiscoverDeckOffset(
          initialOffset,
          loopSpan,
        );
      } else {
        container.scrollLeft = normalizeDiscoverDeckOffset(
          initialOffset,
          loopSpan,
        );
      }
    });

    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [
    filteredDiscoverItems,
    filteredDiscoverItemsLength,
    isDiscoverMode,
    isMobileDiscoverLayout,
    measureDiscoverDeckItemExtent,
    normalizeDiscoverDeckOffset,
  ]);

  useEffect(() => {
    if (!isDiscoverMode || typeof window === "undefined") {
      return;
    }

    const container = discoverDeckRef.current;
    if (!container || filteredDiscoverItemsLength <= 1) {
      return;
    }

    const realign = () => {
      const current = isMobileDiscoverLayout
        ? container.scrollTop
        : container.scrollLeft;
      const extent = measureDiscoverDeckItemExtent();
      if (extent <= 0) {
        return;
      }

      const loopSpan = extent * filteredDiscoverItemsLength;
      const normalized = normalizeDiscoverDeckOffset(current, loopSpan);
      if (Math.abs(normalized - current) <= 0.5) {
        return;
      }

      if (isMobileDiscoverLayout) {
        container.scrollTop = normalized;
      } else {
        container.scrollLeft = normalized;
      }
    };

    const frameId = window.requestAnimationFrame(realign);
    window.addEventListener("resize", realign);
    return () => {
      window.cancelAnimationFrame(frameId);
      window.removeEventListener("resize", realign);
    };
  }, [
    filteredDiscoverItemsLength,
    isDiscoverMode,
    isMobileDiscoverLayout,
    measureDiscoverDeckItemExtent,
    normalizeDiscoverDeckOffset,
  ]);

  useEffect(() => {
    if (isMobileDiscoverLayout) {
      discoverDeckDragRef.current = {
        active: false,
        lastX: 0,
      };
      discoverDeckRef.current?.classList.remove("cursor-grabbing");
    }
  }, [isMobileDiscoverLayout]);

  useEffect(() => {
    if (!isDiscoverMode || !isMobileDiscoverLayout) {
      setIsMobileDiscoverSearchCollapsed(false);
      discoverDeckTouchIntentRef.current = false;
      discoverDeckLastScrollTopRef.current = 0;
      return;
    }

    const container = discoverDeckRef.current;
    discoverDeckLastScrollTopRef.current = container?.scrollTop ?? 0;
  }, [
    isDiscoverMode,
    isMobileDiscoverLayout,
    setIsMobileDiscoverSearchCollapsed,
  ]);

  const handleDiscoverDeckTouchStart = useCallback(() => {
    discoverDeckLastScrollTopRef.current =
      discoverDeckRef.current?.scrollTop ?? 0;
    discoverDeckTouchIntentRef.current = true;
  }, []);

  return {
    discoverDeckRef,
    isMobileDiscoverSearchCollapsed,
    setIsMobileDiscoverSearchCollapsed,
    handleDiscoverDeckScroll,
    handleDiscoverDeckWheel,
    handleDiscoverDeckMouseDown,
    handleDiscoverDeckTouchStart,
  };
}
