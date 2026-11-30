import type { ReactElement } from "react";

export type AndroidComicReaderSegmentsProps<T extends string> = {
  value: T;
  options: { label: string; value: T }[];
  onValueChange: (value: T) => void;
  testID: string;
};

type AndroidSegmentsComponent = <T extends string>(
  props: AndroidComicReaderSegmentsProps<T>,
) => ReactElement;

// Metro supplies the Compose implementation on Android.
export const AndroidComicReaderSegments: AndroidSegmentsComponent | undefined =
  undefined;
