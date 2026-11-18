import { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet } from "react-native";
import type { SharedValue } from "react-native-reanimated";
import type { SourceShelfItem, SourceType } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import { CachedCoverImage } from "../../../components/CachedCoverImage";
import {
  GeneratedCover,
  getGeneratedCoverKind,
  getGeneratedCoverLabel,
} from "../../../components/GeneratedCover";
import { buildSourceCoverImageSource } from "../sourceCoverImage";
import { resolveSourceListCoverUrl } from "../sourceCoverUrl";
import { getBookMonogram } from "../screens/SourcesScreen.helpers";
import type { CoverArtwork } from "./bookModeLayout";
import { BookTilt } from "./BookTilt";

/** One cover owner. Decorative native layers have no domain or navigation work. */
export function AnimatedBook({
  item,
  activeSourceType,
  imageAuthToken,
  width,
  depth,
  reducedMotion,
  interactionEnabled = true,
  onInteractionChange,
  onArtworkReady,
}: {
  item: SourceShelfItem;
  activeSourceType?: SourceType;
  imageAuthToken: string | null;
  width: number;
  depth: SharedValue<number>;
  reducedMotion: boolean;
  interactionEnabled?: boolean;
  onInteractionChange?: (active: boolean) => void;
  onArtworkReady: (artwork: CoverArtwork) => void;
}) {
  const { t } = useI18n();
  const url = resolveSourceListCoverUrl(item);
  const source = buildSourceCoverImageSource(url, imageAuthToken, {
    accessTokenQueryFallback: false,
  });
  const [displayed, setDisplayed] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const displayedRef = useRef(false);
  const kind =
    item.source_format?.trim().toLowerCase() === "pdf"
      ? "pdf"
      : getGeneratedCoverKind(activeSourceType);
  const callbacks = useRef(onArtworkReady);
  callbacks.current = onArtworkReady;
  useEffect(() => {
    // Publish fallback readiness only after its artwork has been committed.
    if (!source || unavailable) callbacks.current("generated");
  }, [Boolean(source), unavailable]);
  const onDisplay = useCallback(() => {
    displayedRef.current = true;
    setDisplayed(true);
    callbacks.current("image");
  }, []);
  const onSettled = useCallback(() => {
    // A denial/unavailable managed cover is NOT successful artwork display.
    if (!displayedRef.current) setUnavailable(true);
  }, []);
  const generatedArtwork = (
    <GeneratedCover
      maxFontSizeMultiplier={1}
      glyph={getBookMonogram(item.title)}
      kind={kind}
      label={getGeneratedCoverLabel(kind, t)}
      title={item.title}
    />
  );
  return (
    <BookTilt
      width={width}
      depth={depth}
      enabled={interactionEnabled}
      reducedMotion={reducedMotion}
      onInteractionChange={onInteractionChange}
      spineArtwork={
        displayed && source ? (
          <CachedCoverImage
            source={source}
            cacheOnly
            style={StyleSheet.absoluteFill}
            contentFit="cover"
            transition={0}
          />
        ) : !source || unavailable ? (
          generatedArtwork
        ) : null
      }
    >
      {!displayed && (!source || unavailable) ? generatedArtwork : null}
      {source ? (
        <CachedCoverImage
          source={source}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          recyclingKey={url}
          transition={0}
          onDisplay={onDisplay}
          onSettled={onSettled}
        />
      ) : null}
    </BookTilt>
  );
}
