import { NativeModule, requireNativeModule } from "expo-modules-core";

import type {
  NoQuitLingoMedia3AudioModuleEvents,
  NoQuitLingoMedia3AudioNativeModuleContract,
} from "./NoQuitLingoMedia3Audio.types";

type NoQuitLingoMedia3AudioModule =
  NativeModule<NoQuitLingoMedia3AudioModuleEvents> &
    NoQuitLingoMedia3AudioNativeModuleContract;

export default requireNativeModule<NoQuitLingoMedia3AudioModule>(
  "NoQuitLingoMedia3Audio",
);
