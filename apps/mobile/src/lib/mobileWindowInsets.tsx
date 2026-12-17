import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  Dimensions,
  I18nManager,
  Platform,
  TextInput,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
} from "react-native";
import {
  type EdgeInsets,
  type Rect,
  useSafeAreaFrame,
  useSafeAreaInsets,
} from "react-native-safe-area-context";

import { measureTabFrame } from "../../modules/mini-player-edge";
import { ChromeFontScale } from "../components/ui/ChromeText";
import { MINI_PLAYER_GUTTER } from "../components/ui/miniPlayerDockGeometry";
import {
  getFloatingTabBarInset,
  getPlayerBarBottomOffset,
} from "../navigation/tabBarStyle";

const WindowInsets = createContext<EdgeInsets | null>(null);
type WindowFrame = { width: number; height: number; fontScale: number };
const PresentationFrame = createContext<WindowFrame | null>(null);
const SafePaneWidth = createContext(0);

// The native tab viewport resizes before a concurrent navigator render can
// finish. Publish the window on the same priority as the player, then pair
// it with measured edges below. Dimensions keeps a stable object per event.
function subscribeWindow(notify: () => void) {
  const subscription = Dimensions.addEventListener("change", notify);
  return () => subscription.remove();
}
const readWindow = () => Dimensions.get("window");

// A full-width 2:3 cover fits on a tall phone. In a shorter pane keep the
// content clear of overlapping controls instead of drawing underneath them.
// Subscribe to the layout change, not every intermediate rotation width.
export function isBoundedViewport({
  width,
  height,
}: Pick<WindowFrame, "width" | "height">) {
  return Platform.OS === "ios" && width > 0 && height < width * 1.5;
}

function needsBoundedViewport() {
  return isBoundedViewport(readWindow());
}

function useIosBoundedViewport() {
  return useSyncExternalStore(
    subscribeWindow,
    needsBoundedViewport,
    needsBoundedViewport,
  );
}

export const useBoundedViewport =
  Platform.OS === "ios" ? useIosBoundedViewport : () => false;

const retainFrame = () => () => {};
function useIOSWindow(frame?: WindowFrame | null): WindowFrame {
  return useSyncExternalStore(
    frame ? retainFrame : subscribeWindow,
    frame ? () => frame : readWindow,
  );
}
const useWindow = Platform.OS === "ios" ? useIOSWindow : useWindowDimensions;

// The player, in-player sheets and full-window modals need one destination,
// not separate guesses from their (potentially detached) screen providers.
export function useMobileWindowFrame() {
  return useWindow(useContext(PresentationFrame));
}

// The retained navigator can take longer to render than the transition.
// Never publish predicted Dimensions without the corresponding window edges.
function createPlayerWindowStore(frame: WindowFrame | null) {
  type Size = Pick<WindowFrame, "width" | "height">;
  let current: (WindowFrame & EdgeInsets) | undefined;
  let listener: (() => void) | undefined;
  let target: Size | null = null;

  function measure(layout: Size) {
    const matches = (size: Size) =>
      Math.abs(layout.width - size.width) < 1 &&
      Math.abs(layout.height - size.height) < 1;
    // A matching host event may retry an early measurement, but must not
    // invalidate its result while the main queue is returning it.
    if (!target || !matches(target)) target = layout;
    const request = target;
    if (!frame || matches(frame)) {
      if (current) {
        current = undefined;
        listener?.();
      }
      return;
    }
    if (current && matches(current)) return;
    measureTabFrame()?.then(
      (next) => {
        if (
          request !== target ||
          !next ||
          !matches(next) ||
          (current && matches(current))
        )
          return;
        current = { ...next, fontScale: frame.fontScale };
        listener?.();
      },
      () => {
        /* The root still delivers the measured frame. */
      },
    );
  }

  return {
    getSnapshot: () => current,
    subscribe(notify: () => void) {
      listener = notify;
      const subscription = Dimensions.addEventListener(
        "change",
        ({ window }) => {
          const from = current ?? frame;
          if (!from) return;
          // A panel transfer changes the short edge. A focused keyboard can
          // become visible on the new display before Fabric sends onLayout.
          // For turns on one panel wait for the host before expanding. When
          // a focused editor narrows, its host can lag until keyboard re-entry,
          // leaving both columns clipped even after the window is upright.
          const shortEdge = (size: Size) => Math.min(size.width, size.height);
          const narrowingEditor =
            window.width < from.width - 1 &&
            TextInput.State.currentlyFocusedInput();
          if (
            narrowingEditor ||
            Math.abs(shortEdge(from) - shortEdge(window)) >= 1
          )
            measure(window);
        },
      );
      return () => {
        subscription.remove();
        target = null;
        listener = undefined;
      };
    },
    onLayout({ nativeEvent: { layout } }: LayoutChangeEvent) {
      measure(layout);
    },
  };
}

export function PlayerWindow({ children }: { children: ReactNode }) {
  const frame = useContext(PresentationFrame);
  const insets = useContext(WindowInsets);
  // Retire a provisional measurement as soon as the provider catches up.
  // Same-size half turns always take their physical edges from the root.
  const store = useMemo(() => createPlayerWindowStore(frame), [frame]);
  const next = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return (
    <View
      style={{ flex: 1 }}
      className="bg-surface-canvas"
      onLayout={store.onLayout}
    >
      <PresentationFrame.Provider value={next ?? frame}>
        <WindowInsets.Provider value={next ?? insets}>
          {children}
        </WindowInsets.Provider>
      </PresentationFrame.Provider>
    </View>
  );
}

// Full-pane shelves use this geometry directly. Nested and standalone
// lists measure their own viewport; zero means no provider is present.
export function useSafePaneWidth() {
  return useContext(SafePaneWidth);
}
const TabInsets = createContext<EdgeInsets | null>(null);
export function useMeasuredTabInsets() {
  return useContext(TabInsets);
}

// A folded player keeps ownership of playback and its runtime guards. Other
// floating controls can expose that same transport without opening the player.
type DockedPlayback = { playing: boolean; toggle: () => void };
const DockedPlayer = createContext<DockedPlayback | null>(null);
export const ReportDockedPlayback = createContext<
  ((value: DockedPlayback | null) => void) | null
>(null);
export function useDockedPlayback() {
  return useContext(DockedPlayer);
}

const MiniPlayerHeight = createContext(0);
const UploadHeight = createContext(0);
export const ReportUploadHeight = createContext<
  ((height: number) => void) | null
>(null);

export function useUploadClearance() {
  const height = useContext(UploadHeight);
  return height > 0 ? height + 12 : 0;
}

export const ReportMiniPlayerHeight = createContext<
  ((height: number) => void) | null
>(null);
export const ReportTabInsets = createContext<
  ((insets: EdgeInsets, frame: Rect) => void) | null
>(null);

// Insets are physical. Fabric can mirror left/right style properties in RTL.
export function getSafeSidePadding(
  { left, right }: Pick<EdgeInsets, "left" | "right">,
  gutter = 0,
) {
  const mirror =
    left !== right && I18nManager.isRTL && I18nManager.doLeftAndRightSwapInRTL;
  return {
    paddingLeft: gutter + (mirror ? right : left),
    paddingRight: gutter + (mirror ? left : right),
  };
}

/** Only short panes use the native tab inset. Keep the original floating-bar
 * clearance on phones: it determines the positions of Review's letter targets. */
export function useTabContentBottomInset(bottom: number) {
  return useBoundedViewport() ? bottom : getFloatingTabBarInset(bottom);
}

export function MobileWindowInsetProvider({
  children,
}: {
  children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const frame = useSafeAreaFrame();
  const window = useWindow();
  // Pair the safe edges and bounds from one native event. If Dimensions
  // arrives first, reuse a previously observed frame only for that size.
  // A same-size half turn always takes its physical edges from the provider.
  const windows = useRef(new Map<string, EdgeInsets>());
  const tabHeights = useRef(new Map<string, number>());
  const measuredFrame = useRef(frame);
  const sizeKey = `${window.width}:${window.height}`;
  const validFrame = frame.width > 0 && frame.height > 0;
  const matched =
    validFrame &&
    Math.abs(window.width - frame.width) < 1 &&
    Math.abs(window.height - frame.height) < 1;
  useLayoutEffect(() => {
    if (Platform.OS !== "ios" || !matched) return;
    measuredFrame.current = frame;
    const cache = windows.current;
    if (cache.size >= 8 && !cache.has(sizeKey)) {
      cache.clear();
      tabHeights.current.clear();
    }
    cache.set(sizeKey, insets);
  }, [frame, insets, matched, sizeKey]);

  const providerAhead =
    frame.width !== measuredFrame.current.width ||
    frame.height !== measuredFrame.current.height;
  const cached =
    Platform.OS === "ios" && !matched && !providerAhead
      ? windows.current.get(sizeKey)
      : undefined;
  const [earlyFrame, setEarlyFrame] = useState<{
    key: string;
    insets: EdgeInsets;
    bar: number;
  }>();
  const unmeasured =
    Platform.OS === "ios" && !matched && !providerAhead && !cached;
  useLayoutEffect(() => {
    if (!unmeasured) return;
    let active = true;
    // On a previously unseen panel Dimensions can arrive a full rotation
    // before the root provider. Don't infer the rail from the aspect ratio:
    // even the narrow outer display can have a lateral status bar.
    measureTabFrame()?.then(
      (next) => {
        if (
          !active ||
          !next ||
          Math.abs(next.width - window.width) >= 1 ||
          Math.abs(next.height - window.height) >= 1
        )
          return;
        const { top, left, bottom, right, bar } = next;
        setEarlyFrame({
          key: sizeKey,
          insets: { top, left, bottom, right },
          bar,
        });
      },
      () => {
        /* The provider remains authoritative if native measurement fails. */
      },
    );
    return () => {
      active = false;
    };
  }, [sizeKey, unmeasured, window.height, window.width]);
  const early =
    unmeasured && earlyFrame?.key === sizeKey ? earlyFrame.insets : undefined;
  const physical = cached ?? early ?? insets;
  const { width, height } = cached || early || !validFrame ? window : frame;
  const presentation = useMemo(
    () => ({ width, height, fontScale: window.fontScale }),
    [height, width, window.fontScale],
  );
  const [playerHeight, setPlayerHeight] = useState(0);
  const [dockedPlayback, setDockedPlayback] = useState<DockedPlayback | null>(
    null,
  );
  const [uploadHeight, setUploadHeight] = useState(0);
  const [measurement, setMeasurement] = useState<{
    window: EdgeInsets;
    frame: Rect;
    tab: EdgeInsets;
  }>();
  const report = useCallback(
    (tab: EdgeInsets, localFrame: Rect) => {
      // Detached screens can report zero or still have the previous bounds
      // for a frame. Neither describes the newly attached tab bar.
      if (
        localFrame.width <= 0 ||
        localFrame.height <= 0 ||
        Math.abs(localFrame.width - frame.width) >= 1 ||
        Math.abs(localFrame.height - frame.height) >= 1 ||
        tab.top < insets.top ||
        (insets.top === 0 && (insets.left || insets.right) && tab.top > 0) ||
        tab.bottom < insets.bottom ||
        tab.left < insets.left ||
        tab.right < insets.right ||
        !(tab.top || tab.bottom || tab.left || tab.right)
      ) {
        return;
      }
      setMeasurement((previous) =>
        previous?.window === insets &&
        previous.frame === frame &&
        previous.tab.top === tab.top &&
        previous.tab.bottom === tab.bottom &&
        previous.tab.left === tab.left &&
        previous.tab.right === tab.right
          ? previous
          : { window: insets, frame, tab },
      );
    },
    [frame, insets],
  );
  const current =
    measurement?.window === insets &&
    measurement.frame === frame &&
    !cached &&
    !early
      ? measurement.tab
      : null;
  const key = `${width}:${height}`;
  const sideRail =
    physical.top === 0 && Boolean(physical.left || physical.right);
  const extra = current ? current.bottom - physical.bottom : 0;
  useLayoutEffect(() => {
    if (matched && extra > 0 && !sideRail) tabHeights.current.set(key, extra);
  }, [extra, key, matched, sideRail]);

  // UIKit briefly reports window-only insets while reattaching its bottom
  // bar. Keep the measured *excess*, not the previous window's home inset.
  // Equal insets are genuine on the lateral rail.
  const provisional =
    earlyFrame?.key === key ? Math.max(0, earlyFrame.bar - physical.bottom) : 0;
  const bottom =
    physical.bottom +
    (extra || (sideRail ? 0 : (tabHeights.current.get(key) ?? provisional)));
  const tabInsets = useMemo(() => {
    if (Platform.OS !== "ios") return current;
    const edges = current ?? physical;
    return bottom === edges.bottom ? edges : { ...edges, bottom };
  }, [bottom, current, physical]);
  const pane = tabInsets ?? physical;
  const paneHint = width - pane.left - pane.right;
  return (
    <PresentationFrame.Provider value={presentation}>
      <WindowInsets.Provider value={physical}>
        <ReportTabInsets.Provider value={report}>
          <TabInsets.Provider value={tabInsets}>
            <ReportMiniPlayerHeight.Provider value={setPlayerHeight}>
              <MiniPlayerHeight.Provider value={playerHeight}>
                <SafePaneWidth.Provider value={paneHint}>
                  <ChromeFontScale.Provider
                    value={Platform.OS === "ios" ? window.fontScale : 1}
                  >
                    <ReportUploadHeight.Provider value={setUploadHeight}>
                      <UploadHeight.Provider value={uploadHeight}>
                        <ReportDockedPlayback.Provider
                          value={setDockedPlayback}
                        >
                          <DockedPlayer.Provider value={dockedPlayback}>
                            {children}
                          </DockedPlayer.Provider>
                        </ReportDockedPlayback.Provider>
                      </UploadHeight.Provider>
                    </ReportUploadHeight.Provider>
                  </ChromeFontScale.Provider>
                </SafePaneWidth.Provider>
              </MiniPlayerHeight.Provider>
            </ReportMiniPlayerHeight.Provider>
          </TabInsets.Provider>
        </ReportTabInsets.Provider>
      </WindowInsets.Provider>
    </PresentationFrame.Provider>
  );
}

/** Measured bar only, excluding safe-area and navigation offsets. A retained
 * player can be hidden by its route without losing its return geometry. */
export function useMiniPlayerHeight() {
  return useContext(MiniPlayerHeight);
}

// Measured above the tab safe edge. The upload card sits 24pt above that
// edge, or 18pt above the player at +24. Leave 8pt above the card.
function useIosTabOverlayHeight(standalone = false) {
  const player = useMiniPlayerHeight();
  const upload = useUploadClearance();
  if (upload) return upload + 20 + (player ? player + 18 : 0);
  return player ? player + (standalone ? 28 : 16) : 0;
}

function useIosTabPlayerClearance() {
  const dock = useIosTabOverlayHeight();
  const { bottomOffset } = useMobileOverlayLayout(true);
  return dock ? bottomOffset - MINI_PLAYER_GUTTER + dock : 0;
}

// Android owns its floating bar inset. Inactive tabs need not subscribe to
// iOS dock, upload or viewport measurements just to return zero clearance.
export const useTabOverlayHeight =
  Platform.OS === "ios" ? useIosTabOverlayHeight : () => 0;
export const useTabPlayerClearance =
  Platform.OS === "ios" ? useIosTabPlayerClearance : () => 0;

/** Full-window modals don't share the presenting tab's system bars. */
export function useMobileWindowInsets(): EdgeInsets {
  const windowInsets = useContext(WindowInsets);
  const localInsets = useSafeAreaInsets();
  return windowInsets ?? localInsets;
}

// With a lateral status bar, iOS can deliver a top-edge tap to BOTH the
// toolbar button and the underlying scroll view (even a tap in empty chrome).
// Preserve normal status-bar scrolling where it owns a separate top inset.
export function useToolbarScrollsToTop() {
  const window = useContext(WindowInsets);
  return !(
    Platform.OS === "ios" &&
    window?.top === 0 &&
    (window.left || window.right)
  );
}

export function useMobileWindowBottomInset(): number {
  return useMobileWindowInsets().bottom;
}

/** The global player and feedback hosts are siblings of the native navigator. */
export function useMobileOverlayLayout(isTabScreen: boolean) {
  const window = useMobileWindowInsets();
  const tab = useMeasuredTabInsets();
  const bounded = useBoundedViewport();
  // Use the native bar's actual top on tall iPhones too. Equal insets can
  // describe a side rail in a short pane, but not a measured bottom bar.
  if (
    Platform.OS === "ios" &&
    isTabScreen &&
    tab &&
    (bounded || tab.bottom > window.bottom)
  ) {
    return {
      insets: tab,
      bottomOffset: tab.bottom + MINI_PLAYER_GUTTER,
      tabBottom: tab.bottom,
    };
  }
  return {
    insets: window,
    bottomOffset: getPlayerBarBottomOffset(window.bottom, isTabScreen),
    tabBottom: undefined,
  };
}
