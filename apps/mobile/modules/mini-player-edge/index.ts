import { requireNativeView, requireOptionalNativeModule } from "expo";
import { Platform, View, type ViewProps } from "react-native";

export type MiniPlayerEdgeViewProps = ViewProps & { active?: boolean };

// Older development clients and non-Android platforms keep ordinary gestures
// until the native module is available. Do not pretend a JS Back handler can
// hand an OS-owned touch sequence back to the dock.
export const MiniPlayerEdgeView =
  Platform.OS === "android" && requireOptionalNativeModule("MiniPlayerEdge")
    ? requireNativeView<MiniPlayerEdgeViewProps>("MiniPlayerEdge")
    : null;

type TabFrame = {
  width: number;
  height: number;
  top: number;
  left: number;
  right: number;
  bottom: number;
  bar: number;
};

const scrollEdge = Platform.OS === "ios" && !Platform.isPad
  ? requireOptionalNativeModule<{
      measureTabFrame?: () => Promise<TabFrame | null>;
      supportsTabTransitions?: boolean;
      supportsDockViewport?: boolean;
    }>(
      "MiniPlayerScrollEdge",
    )
  : null;

export const TabContentView = scrollEdge?.supportsTabTransitions
  ? requireNativeView<ViewProps>("MiniPlayerScrollEdge", "TabContentView")
  : View;

export const PlayerDockViewport = scrollEdge?.supportsDockViewport
  ? requireNativeView<ViewProps & { tabBottom: number | null; measuredWidth: number }>(
      "MiniPlayerScrollEdge", "PlayerDockViewport",
    )
  : null;

export function measureTabFrame() {
  return scrollEdge?.measureTabFrame?.();
}

// A client built before the iPhone scroll-edge host keeps its existing glass.
export const MiniPlayerScrollEdgeView = scrollEdge
    ? requireNativeView<
        ViewProps & { activeRoute: string | null; cornerRadius: number }
      >("MiniPlayerScrollEdge")
    : null;
