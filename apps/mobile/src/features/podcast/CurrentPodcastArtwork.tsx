import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Image, type ImageProps, type ImageRef } from "expo-image";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { Headphones } from "lucide-react-native";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { selectCurrentEpisode, usePodcastStore } from "@noquitlingo/store";
import type { PodcastEpisode } from "@noquitlingo/api";
import { useCacheAdmission } from "@noquitlingo/shared";
import { getMobileMediaCache } from "../../lib/mobileClientCache";

import { useMobileCachedImage } from "../../hooks/useMobileCachedImage";
import { resolvePodcastPlayerArtworkUrls } from "./playerDisplayEpisode";
import { PodcastArtworkImage } from "./PodcastArtworkImage";
import { PodcastEntryArtworkImage } from "./PodcastEntryArtworkImage";
import { getPodcastArtworkPreview } from "./podcastArtworkPreview";
import type { MiniPlayerEdgeArtwork } from "../../components/ui/miniPlayerEdgeArtwork";

type ArtworkModel = ReturnType<typeof useMobileCachedImage>;
type DecodedArtwork = {
  identity: string;
  uri: string;
  image: ImageRef;
  isCurrent(): boolean;
};
type CurrentArtwork = {
  episodeId: number | undefined;
  identity: string;
  model: ArtworkModel;
  decoded: DecodedArtwork | null;
  displayBytes: string | null;
  onDisplayPixels(identity: string, uri: string, base64: string): void;
  onError(): void;
};
const ArtworkContext = createContext<CurrentArtwork | null>(null);

/** One visible playback session owns its artwork even while its routes are
 * closed. This is a mounted media lease, not a longer-lived general warm cache. */
export function CurrentPodcastArtworkProvider({
  children,
}: {
  children: ReactNode;
}) {
  const episode = usePodcastStore(selectCurrentEpisode);
  const candidates = episode ? resolvePodcastPlayerArtworkUrls(episode) : [];
  const admission = useCacheAdmission(getMobileMediaCache());
  const candidateIdentity = JSON.stringify([admission, candidates[0]]);
  const [failed, setFailed] = useState({ identity: "", uris: [] as string[] });
  const requestedUri = candidates.find(
    (uri) =>
      failed.identity !== candidateIdentity || !failed.uris.includes(uri),
  );
  const model = useMobileCachedImage(
    requestedUri ?? "",
    undefined,
    "covers",
    true,
    !requestedUri,
  );
  const identity = JSON.stringify([
    model.admission.epoch,
    model.displayEpoch,
    model.scope,
    episode?.id,
    requestedUri,
  ]);
  const uri = model.data.uri;
  const transient = model.data.transient === true;
  const [decoded, setDecoded] = useState<DecodedArtwork | null>(null);
  const [displayedPixels, setDisplayedPixels] = useState<{
    identity: string;
    uri: string;
    base64: string;
  } | null>(null);
  const activeDisplay = useRef({ identity, uri, admission });
  activeDisplay.current = { identity, uri, admission };
  const onDisplayPixels = useCallback(
    (ownerIdentity: string, sourceUri: string, base64: string) => {
      const active = activeDisplay.current;
      if (
        active.identity !== ownerIdentity ||
        active.uri !== sourceUri ||
        active.admission !== getMobileMediaCache().getAdmission()
      )
        return;
      setDisplayedPixels({ identity: ownerIdentity, uri: sourceUri, base64 });
    },
    [],
  );

  useEffect(() => {
    if (
      requestedUri &&
      model.data.status === "unavailable" &&
      !model.managedCover
    ) {
      setFailed((previous) => ({
        identity: candidateIdentity,
        uris: [
          ...(previous.identity === candidateIdentity ? previous.uris : []),
          requestedUri,
        ],
      }));
    }
  }, [candidateIdentity, requestedUri, model.data.status, model.managedCover]);

  useEffect(() => {
    // loadAsync uses the native disk cache. Only decode already-retainable local
    // podcast files here, never a remote URL or private/no-store display bytes.
    if (!uri?.startsWith("file://") || transient || model.managedCover) return;
    let current = true;
    let retained: ImageRef | undefined;
    void Image.loadAsync({ uri }, { maxWidth: 1024, maxHeight: 1024 }).then(
      (image) => {
        if (!current) {
          image.release();
          return;
        }
        retained = image;
        setDecoded({ identity, uri, image, isCurrent: () => current });
      },
      () => {
        // The ordinary image view still owns decode-error repair/fallback.
      },
    );
    return () => {
      current = false;
      retained?.release();
    };
  }, [identity, uri, transient, model.managedCover]);

  return (
    <ArtworkContext.Provider
      value={{
        episodeId: episode?.id,
        identity,
        model,
        displayBytes:
          displayedPixels?.identity === identity && displayedPixels.uri === uri
            ? displayedPixels.base64
            : null,
        onDisplayPixels,
        onError: () => {
          setDecoded(null);
          setDisplayedPixels(null);
          model.actions.failed();
        },
        decoded:
          !transient &&
          !model.managedCover &&
          decoded?.identity === identity &&
          decoded.uri === uri &&
          decoded.isCurrent()
            ? decoded
            : null,
      }}
    >
      {children}
    </ArtworkContext.Provider>
  );
}

/** Share the current display lease, not a new fetch or longer-lived cache.
 * Memory-only covers go straight to an in-memory decoder; they never enter a
 * native URI loader. Withdrawal/episode changes retire both face and liquid. */
export function useCurrentPodcastArtworkEdgeSource(
  episodeId: number | undefined,
): MiniPlayerEdgeArtwork | undefined {
  const current = useContext(ArtworkContext);
  if (!current || current.episodeId !== episodeId) return undefined;
  const uri = current.model.data.uri;
  if (uri?.startsWith("data:image/")) {
    const marker = uri.indexOf(";base64,");
    if (marker !== -1) {
      return {
        kind: "display-bytes",
        identity: current.identity,
        base64: uri.slice(marker + 8),
      };
    }
  }
  if (current.displayBytes) {
    return {
      kind: "display-bytes",
      identity: current.identity,
      base64: current.displayBytes,
    };
  }
  const decoded = current.decoded;
  if (!decoded?.isCurrent()) return undefined;
  return {
    kind: "retained-file",
    uri: decoded.uri,
    identity: JSON.stringify([current.identity, decoded.uri]),
  };
}

type CurrentPodcastArtworkImageProps = {
  previewToken?: string;
  episode: Pick<PodcastEpisode, "id" | "image_url">;
  style?: ImageProps["style"];
  className?: string;
  fallbackIconSize?: number;
  testID?: string;
  onDisplay?: () => void;
};

/** Views opened during playback share its admitted source/decoded image. An
 * already-mounted preview keeps its own live lease instead of remounting a
 * blank image when playback starts. Neither choice captures bytes/admission. */
export function CurrentPodcastArtworkImage(
  props: CurrentPodcastArtworkImageProps,
) {
  return (
    <PodcastArtworkView
      key={`${props.episode.id}:${props.previewToken ?? ""}`}
      {...props}
    />
  );
}

function PodcastArtworkView({
  episode,
  previewToken,
  style,
  className,
  fallbackIconSize = 24,
  testID = "podcast-artwork-image",
  onDisplay,
}: CurrentPodcastArtworkImageProps) {
  const current = useContext(ArtworkContext);
  const [entryPreview] = useState(() =>
    getPodcastArtworkPreview(episode.id, previewToken),
  );
  const [previewOwner] = useState(
    () => !current || current.episodeId !== episode.id,
  );
  if (entryPreview) {
    return (
      <PodcastEntryArtworkImage
        preview={entryPreview}
        style={style}
        className={className}
        testID={testID}
        onDisplay={onDisplay}
      />
    );
  }
  if (previewOwner || !current || current.episodeId !== episode.id) {
    return (
      <PodcastArtworkImage
        uris={resolvePodcastPlayerArtworkUrls(episode)}
        style={style}
        className={className}
        fallbackIconSize={fallbackIconSize}
        testID={testID}
        onDisplay={onDisplay}
      />
    );
  }
  return (
    <PlaybackArtworkImage
      artwork={current}
      style={style}
      className={className}
      testID={testID}
      fallbackIconSize={fallbackIconSize}
      onDisplay={onDisplay}
    />
  );
}

function PlaybackArtworkImage({
  artwork,
  style,
  className,
  testID,
  fallbackIconSize,
  onDisplay,
}: {
  artwork: CurrentArtwork;
  fallbackIconSize: number;
  onDisplay?: () => void;
} & Pick<ImageProps, "style" | "className" | "testID">) {
  const { identity, model, decoded } = artwork;
  const { colors } = useMobileTheme();
  const uri = model.data.uri;
  const [displayed, setDisplayed] = useState<string | null>(null);
  const displayIdentity = JSON.stringify([identity, uri]);
  const current = useRef(displayIdentity);
  const imageView = useRef<Image>(null);
  const capturedDisplay = useRef<string | null>(null);
  current.current = displayIdentity;
  const ready = !!uri && (!!decoded || displayed === displayIdentity);
  return (
    <View
      className={className}
      style={[styles.frame, style as StyleProp<ViewStyle>]}
    >
      <Image
        ref={imageView}
        style={StyleSheet.absoluteFill}
        testID={testID}
        source={
          decoded?.image ??
          (uri
            ? {
                uri,
                cacheKey: model.data.transient
                  ? undefined
                  : JSON.stringify([identity, uri]),
              }
            : null)
        }
        contentFit="cover"
        cachePolicy={
          model.data.transient || model.managedCover ? "none" : "memory"
        }
        recyclingKey={identity}
        transition={0}
        onError={() => {
          if (current.current === displayIdentity) artwork.onError();
        }}
        onDisplay={() => {
          if (!uri || current.current !== displayIdentity) return;
          setDisplayed(displayIdentity);
          if (
            /^https?:\/\//.test(uri) &&
            !artwork.displayBytes &&
            capturedDisplay.current !== displayIdentity
          ) {
            capturedDisplay.current = displayIdentity;
            // A working native HTTP fallback may have no retained file. Share
            // only its displayed pixels: this performs no fetch or disk write.
            void import("@shopify/react-native-skia")
              .then(async ({ ImageFormat, makeImageFromView }) => {
                if (current.current !== displayIdentity) return;
                const image = await makeImageFromView(imageView);
                if (!image) return;
                try {
                  if (current.current === displayIdentity)
                    artwork.onDisplayPixels(
                      identity,
                      uri,
                      image.encodeToBase64(ImageFormat.PNG, 100),
                    );
                } finally {
                  image.dispose();
                }
              })
              .catch(() => {
                // The native cover remains the decode/capture fallback.
              });
          }
          onDisplay?.();
        }}
      />
      {!ready ? (
        <View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            styles.fallback,
            { backgroundColor: colors.surface.raised },
          ]}
          testID={`${testID}-placeholder`}
        >
          <Headphones size={fallbackIconSize} color={colors.text.muted} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { overflow: "hidden" },
  fallback: { alignItems: "center", justifyContent: "center" },
});
