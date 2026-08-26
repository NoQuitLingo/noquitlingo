import { NativeModule, requireNativeModule } from "expo-modules-core";

import type {
  LumoraMedia3AudioModuleEvents,
  LumoraMedia3AudioNativeModuleContract,
} from "./LumoraMedia3Audio.types";

type LumoraMedia3AudioModule = NativeModule<LumoraMedia3AudioModuleEvents> &
  LumoraMedia3AudioNativeModuleContract;

export default requireNativeModule<LumoraMedia3AudioModule>(
  "LumoraMedia3Audio",
);
