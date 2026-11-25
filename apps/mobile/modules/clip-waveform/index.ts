import { requireOptionalNativeModule } from "expo";

// Older development clients can still play and seek without the envelope.
export default requireOptionalNativeModule<{
  peaks(uri: string, bins: number): Promise<number[]>;
}>("ClipWaveform");
