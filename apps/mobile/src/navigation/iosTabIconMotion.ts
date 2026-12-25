import { requireOptionalNativeModule } from "expo-modules-core";
import type { NavigationIconId } from "@noquitlingo/shared/navigation-icon-motion";

// Older installed binaries keep their existing static artwork when Metro sends
// this JS. The native module registers its image provider before any tab mounts.
const nativeIcons = requireOptionalNativeModule("NoQuitLingoTabIcons");

export function iosTabIconMotion(icon: NavigationIconId) {
  return nativeIcons
    ? { ios: { iconMotionResource: `noquitlingo/${icon}` } }
    : undefined;
}
