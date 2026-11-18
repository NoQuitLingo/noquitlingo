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
