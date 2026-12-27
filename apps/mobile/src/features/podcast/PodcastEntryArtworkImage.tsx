import { useEffect, useRef, useState } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import type { ImageProps } from "expo-image";
import { useCacheAdmission } from "@noquitlingo/shared";
import { CachedCoverImageView } from "../../components/CachedCoverImage";
import { useMobileCachedImage } from "../../hooks/useMobileCachedImage";
import { getMobileMediaCache } from "../../lib/mobileClientCache";
import {
  resolvePodcastArtworkPreviewUpgrade,
  type PodcastArtworkPreview,
} from "./podcastArtworkPreview";

type Props = Pick<ImageProps, "style" | "className" | "testID"> & {
  preview: PodcastArtworkPreview;
  onDisplay?: () => void;
};

/** The thumbnail stays mounted below a transparent native image, including
 * during decode or upgrade failure. No source swap, white overlay or crossfade.
 * An unrelated feed/publisher cover remains the chosen artwork for this visit. */
export function PodcastEntryArtworkImage({
  preview,
  style,
  className,
  testID = "podcast-artwork-image",
  onDisplay,
}: Props) {
  const cache = getMobileMediaCache();
  const admission = useCacheAdmission(cache);
  const [withdrawn, setWithdrawn] = useState(false);
  const admitted = admission === preview.admission && !withdrawn;
  const upgradeUri = resolvePodcastArtworkPreviewUpgrade(
    preview.episodeId,
    preview.uri,
  );
  // Cache-only preview: warm files can paint synchronously, without another
  // thumbnail download or promoting a no-store response into a reusable cache.
  const thumbnail = useMobileCachedImage(
    admitted ? preview.uri : "",
    undefined,
    "covers",
    false,
    true,
  );
  const upgrade = useMobileCachedImage(
    admitted ? (upgradeUri ?? "") : "",
    undefined,
    "covers",
    false,
    !upgradeUri,
  );
  const denied =
    thumbnail.data.status === "denied" || upgrade.data.status === "denied";
  useEffect(() => {
    if (denied) setWithdrawn(true);
  }, [denied]);
  const visible = admitted && !denied;
  const display = useRef({ visible, onDisplay });
  display.current = { visible, onDisplay };
  useEffect(() => {
    display.current.visible = visible;
    return () => {
      display.current.visible = false;
    };
  }, [visible]);
  const displayed = () => {
    if (display.current.visible && cache.getAdmission() === preview.admission) {
      display.current.onDisplay?.();
    }
  };

  return (
    <View
      className={className}
      style={[styles.frame, style as StyleProp<ViewStyle>]}
    >
      {visible ? (
        <CachedCoverImageView
          model={thumbnail}
          source={{ uri: preview.uri }}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          transition={0}
          testID={testID}
          onDisplay={displayed}
        />
      ) : null}
      {visible && upgradeUri ? (
        <CachedCoverImageView
          model={upgrade}
          source={{ uri: upgradeUri }}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          transition={0}
          testID={`${testID}-upgrade`}
          onDisplay={displayed}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({ frame: { overflow: "hidden" } });
