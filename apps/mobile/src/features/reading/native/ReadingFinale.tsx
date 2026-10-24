import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { StyleSheet, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { cancelAnimation, useSharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import type { SourceShelfItem } from "@lumoralingo/api";
import { FinaleContext, type FinaleAction } from "./ReadingFinalePull";
import { useBookFinale } from "./BookFinaleProvider";
import { BookFinaleOverlay } from "./BookFinaleOverlay";

/** Pull admission stays with the reader; the committed modal belongs to the app. */
export function ReadingFinale({
  enabled,
  item,
  imageAuthToken,
  onExit,
  children,
}: {
  enabled: boolean;
  item: SourceShelfItem | null | undefined;
  imageAuthToken: string | null;
  onExit: () => void | Promise<void>;
  children: React.ReactNode;
}) {
  const present = useBookFinale();
  const [closing, setClosing] = useState(false);
  const [pan, registerPanGesture] = useState<ReturnType<
    typeof Gesture.Pan
  > | null>(null);
  const inactivePan = useMemo(() => Gesture.Pan().enabled(false), []);
  const alive = useRef(true);
  const pullProgress = useSharedValue(0);
  const committed = useSharedValue(false);
  const available = enabled && Boolean(item) && Boolean(present);
  const request = useCallback(() => {
    if (!alive.current || !item || !present) return;
    setClosing(true);
    present((dismiss, isCurrent) => (
      <BookFinaleOverlay
        item={item}
        imageAuthToken={imageAuthToken}
        onReady={onExit}
        onDismiss={dismiss}
        isCurrent={isCurrent}
      />
    ));
  }, [imageAuthToken, item, onExit, present]);
  const finish = useCallback(() => {
    "worklet";
    if (committed.value || !available) return;
    committed.value = true;
    scheduleOnRN(request);
  }, [available, committed, request]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      cancelAnimation(pullProgress);
    };
  }, [pullProgress]);
  const action = useMemo<FinaleAction | null>(
    () =>
      available
        ? { pullProgress, active: closing, finish, registerPanGesture }
        : null,
    [available, closing, finish, pullProgress],
  );
  return (
    <FinaleContext.Provider value={action}>
      <GestureDetector gesture={pan ?? inactivePan}>
        <View style={styles.stage} testID="reading-finale-stage">
          <View style={StyleSheet.absoluteFill} testID="reading-finale-reader">
            {children}
          </View>
        </View>
      </GestureDetector>
    </FinaleContext.Provider>
  );
}
const styles = StyleSheet.create({ stage: { flex: 1, overflow: "hidden" } });
