import { useCallback, useState } from "react";
import type { LayoutChangeEvent } from "react-native";

export function useLargestMeasuredHeight() {
  const [height, setHeight] = useState<number | null>(null);
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    const measuredHeight = Math.ceil(event.nativeEvent.layout.height);
    if (!Number.isFinite(measuredHeight) || measuredHeight <= 0) return;

    setHeight((currentHeight) =>
      currentHeight === null
        ? measuredHeight
        : Math.max(currentHeight, measuredHeight),
    );
  }, []);

  return [height, onLayout] as const;
}
