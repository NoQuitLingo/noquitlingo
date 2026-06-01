import React, { useState } from "react";
import {
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from "react-native";
import { getPodcastSeekMillisFromTrackLocation } from "./playerControls";

type PodcastSeekBarProps = {
  positionMillis: number;
  durationMillis: number;
  onSeek: (millis: number) => void | Promise<void>;
};

export function PodcastSeekBar({
  positionMillis,
  durationMillis,
  onSeek,
}: PodcastSeekBarProps) {
  const [trackWidth, setTrackWidth] = useState(0);
  const [previewMillis, setPreviewMillis] = useState<number | null>(null);
  const canSeek = durationMillis > 1 && trackWidth > 0;
  const visiblePositionMillis = previewMillis ?? positionMillis;
  const progressPercent =
    durationMillis > 0
      ? Math.max(0, Math.min(100, (visiblePositionMillis / durationMillis) * 100))
      : 0;

  const readSeekMillis = (event: GestureResponderEvent) =>
    getPodcastSeekMillisFromTrackLocation({
      locationX: event.nativeEvent.locationX,
      trackWidth,
      durationMillis,
    });

  const updatePreview = (event: GestureResponderEvent) => {
    if (!canSeek) return;
    setPreviewMillis(readSeekMillis(event));
  };

  const commitSeek = (event: GestureResponderEvent) => {
    if (!canSeek) {
      setPreviewMillis(null);
      return;
    }

    const nextMillis = readSeekMillis(event);
    setPreviewMillis(null);
    void onSeek(nextMillis);
  };

  const handleLayout = (event: LayoutChangeEvent) => {
    setTrackWidth(event.nativeEvent.layout.width);
  };

  return (
    <View
      testID="podcast-seek-bar-touch-target"
      accessibilityRole="adjustable"
      accessibilityValue={{
        min: 0,
        max: Math.round(Math.max(0, durationMillis) / 1000),
        now: Math.round(Math.max(0, visiblePositionMillis) / 1000),
      }}
      className="h-7 justify-center"
      onLayout={handleLayout}
      onStartShouldSetResponder={() => canSeek}
      onMoveShouldSetResponder={() => canSeek}
      onResponderGrant={updatePreview}
      onResponderMove={updatePreview}
      onResponderRelease={commitSeek}
      onResponderTerminate={() => setPreviewMillis(null)}
      onResponderTerminationRequest={() => false}
    >
      <View className="h-1 bg-surface-raised rounded-full overflow-hidden">
        <View
          testID="podcast-seek-bar-fill"
          className="h-full bg-action-primary-bg"
          style={{ width: `${progressPercent}%` }}
        />
      </View>
    </View>
  );
}
