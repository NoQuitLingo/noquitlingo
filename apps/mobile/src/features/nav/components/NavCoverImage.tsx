import { createContext, useContext, type ComponentProps } from "react";
import { CachedCoverImage } from "../../../components/CachedCoverImage";
import { ScreenContentActivityContext } from "../../../navigation/ScreenContentActivityContext";
import { buildSourceCoverImageSource } from "../../sources/sourceCoverImage";
import {
  markStartupPhase,
  STARTUP_TIMELINE_ENABLED,
} from "../../diagnostics/startupTimeline";

// Reusable card/image modules must not import the router or its focus lifecycle.
export const NavCoverAuthContext = createContext<string | null | undefined>(
  undefined,
);

type Props = Omit<ComponentProps<typeof CachedCoverImage>, "source"> & {
  source: { uri: string; headers?: Record<string, string> };
};

export function NavCoverImage({ source, ...props }: Props) {
  const token = useContext(NavCoverAuthContext);
  const active = useContext(ScreenContentActivityContext);
  // Freezing React renders does not release an image's pending cache/fetch
  // lease. Retire that leaf before freeze; keep the dashboard state itself.
  if (!active) return null;
  return (
    <CachedCoverImage
      {...props}
      onDisplay={
        STARTUP_TIMELINE_ENABLED
          ? () => {
              markStartupPhase("home-artwork-display");
              props.onDisplay?.();
            }
          : props.onDisplay
      }
      source={
        token === undefined
          ? source
          : buildSourceCoverImageSource(source.uri, token, {
              accessTokenQueryFallback: false,
            })
      }
    />
  );
}
