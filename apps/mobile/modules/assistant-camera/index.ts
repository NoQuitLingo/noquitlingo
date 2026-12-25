import { requireNativeView, requireOptionalNativeModule } from "expo";
import type { Ref } from "react";
import type { ViewProps } from "react-native";

export interface AssistantCameraHandle {
  captureNextFrame(): Promise<{ width: number; height: number; jpeg: string }>;
  stop(): Promise<void>;
}

interface Props extends ViewProps {
  ref?: Ref<AssistantCameraHandle>;
  onCameraReady(): void;
  onUnsupportedClock?(): void;
  onMountError(): void;
}

// Older dev clients can still use the Expo processed-photo path.
export const AssistantCameraView = requireOptionalNativeModule(
  "NoQuitLingoAssistantCamera",
)
  ? requireNativeView<Props>("NoQuitLingoAssistantCamera")
  : null;
