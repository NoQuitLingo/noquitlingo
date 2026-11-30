import { requireNativeView, requireOptionalNativeModule } from "expo";
import { Platform, type ViewProps } from "react-native";

export type MiniPlayerEdgeViewProps = ViewProps & { active?: boolean };

// Older development clients and non-Android platforms keep ordinary gestures
// until the native module is available. Do not pretend a JS Back handler can
// hand an OS-owned touch sequence back to the dock.
export const MiniPlayerEdgeView =
  Platform.OS === "android" && requireOptionalNativeModule("MiniPlayerEdge")
    ? requireNativeView<MiniPlayerEdgeViewProps>("MiniPlayerEdge")
    : null;

// A client built before the iPhone scroll-edge host keeps its existing glass.
export const MiniPlayerScrollEdgeView =
  Platform.OS === "ios" &&
  !Platform.isPad &&
  requireOptionalNativeModule("MiniPlayerScrollEdge")
    ? requireNativeView<
        ViewProps & { activeRoute: string | null; cornerRadius: number }
      >("MiniPlayerScrollEdge")
    : null;
