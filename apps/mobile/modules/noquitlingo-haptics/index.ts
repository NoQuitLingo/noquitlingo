import { requireOptionalNativeModule } from "expo";

interface NoQuitLingoHapticsModule {
  pulseAsync(durationMs: number): Promise<void>;
}

// An older development client stays silent until rebuilt; do not substitute
// the stronger Expo waveform that this module is intended to replace.
export default requireOptionalNativeModule<NoQuitLingoHapticsModule>(
  "NoQuitLingoHaptics",
);
