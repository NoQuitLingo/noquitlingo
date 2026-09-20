import { createContext, useContext, type ComponentProps } from "react";
import { CachedCoverImage } from "../../../components/CachedCoverImage";
import { buildSourceCoverImageSource } from "../../sources/sourceCoverImage";

// Reusable card/image modules must not import the router or its focus lifecycle.
export const NavCoverAuthContext = createContext<string | null | undefined>(
  undefined,
);

type Props = Omit<ComponentProps<typeof CachedCoverImage>, "source"> & {
  source: { uri: string; headers?: Record<string, string> };
};

export function NavCoverImage({ source, ...props }: Props) {
  const token = useContext(NavCoverAuthContext);
  return (
    <CachedCoverImage
      {...props}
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
