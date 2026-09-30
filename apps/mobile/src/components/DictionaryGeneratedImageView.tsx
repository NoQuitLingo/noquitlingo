import React from "react";
import { Image, type ImageProps } from "expo-image";
import { StyleSheet } from "react-native";

/** Presentation only: the protected owner supplies admitted sources. Stories may
 * supply their own local fixture, without weakening production URL admission. */
export function DictionaryGeneratedImageView(
  props: Pick<
    ImageProps,
    | "source"
    | "accessibilityLabel"
    | "recyclingKey"
    | "onLoad"
    | "onError"
    | "onProgress"
  >,
) {
  return (
    <Image
      {...props}
      testID="dictionary-generated-image"
      cachePolicy="none"
      contentFit="cover"
      style={generatedImageStyles.image}
    />
  );
}

export const generatedImageStyles = StyleSheet.create({
  image: { width: "100%", height: 180, borderRadius: 8 },
});
