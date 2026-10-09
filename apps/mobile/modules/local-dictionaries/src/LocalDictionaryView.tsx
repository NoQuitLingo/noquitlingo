import { requireNativeViewManager } from "expo-modules-core";
import type { ComponentType } from "react";
import type { ViewProps, NativeSyntheticEvent } from "react-native";
import { isLocalDictionaryAvailable } from "../index";
export type LocalDictionaryViewProps = ViewProps & {
  presentation: string;
  scrollOffset: number;
  onDictionaryEvent: (event: NativeSyntheticEvent<{ message: string }>) => void;
};
let view: ComponentType<LocalDictionaryViewProps> | undefined;
/** Loading the optional native view must not throw on iOS/Expo Go/browser or
 * normal release shells, where linked originals remain unavailable. */
export function getLocalDictionaryView() {
  if (!isLocalDictionaryAvailable()) return undefined;
  return (view ??=
    requireNativeViewManager<LocalDictionaryViewProps>("LocalDictionaries"));
}
