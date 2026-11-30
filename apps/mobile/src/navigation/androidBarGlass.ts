import { Platform } from "react-native";
import type { MobileTheme } from "../theme/mobileTheme";
import { FLOATING_TAB_BAR_HEIGHT } from "./tabBarStyle";

// Only the passive material is shared. The selector owns its own optics.
export function getAndroidBarGlassProps({ colorScheme, colors }: MobileTheme) {
  const shader = Number(Platform.Version) >= 33;
  return {
    theme: colorScheme,
    fallbackColor: colors.surface.canvas,
    ...(colorScheme === "light" && {
      vibrancy: !shader,
      blurRadius: shader ? 0 : 6,
      refractionHeight: shader ? 12 : FLOATING_TAB_BAR_HEIGHT * (24 / 64),
      refractionAmount: shader ? 2.5 : FLOATING_TAB_BAR_HEIGHT / 2,
    }),
  };
}
