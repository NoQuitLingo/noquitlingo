import { requireNativeViewManager } from "expo-modules-core";
import type { ComponentType } from "react";
import type { ViewProps, NativeSyntheticEvent } from "react-native";
import { isLocalDictionaryAvailable } from "../index";
export type LocalDictionaryViewProps = ViewProps & {
  page: string;
  scrollOffset: number;
  onDictionaryEvent: (event: NativeSyntheticEvent<{ message: string }>) => void;
};
let view: ComponentType<LocalDictionaryViewProps> | undefined;
/** Loading the optional view must not throw in Expo Go/browser, explicitly
 * opted-out builds, or older native shells without the dictionary module. */
export function getLocalDictionaryView() {
  if (!isLocalDictionaryAvailable()) return undefined;
  return (view ??=
    requireNativeViewManager<LocalDictionaryViewProps>("LocalDictionaries"));
}
