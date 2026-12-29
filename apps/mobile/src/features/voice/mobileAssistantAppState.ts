import { AppState, Platform } from "react-native";
import type {
  AssistantController,
  CameraCapture,
} from "@noquitlingo/shared/assistant";

// A permission request belongs to one Share gesture, not every call or the
// whole interval between tapping Share and the native preview becoming ready.
const cameraPrompts = new WeakSet<CameraCapture>();

export function subscribeAssistantAppState(
  controller: AssistantController,
  end: () => void,
) {
  return AppState.addEventListener("change", (activity) => {
    if (activity === "active") return;
    const { state, micStarting, camera, cameraSharing } = controller.get();
    // iOS permission sheets make the app inactive, not backgrounded.
    if (activity === "inactive" && (micStarting || (camera && !cameraSharing)))
      return;
    if (Platform.OS === "android" && activity === "background") {
      if (state === "connecting" && micStarting) return;
      // GrantPermissionsActivity pauses the host. Excuse only that first pause.
      if (camera && cameraPrompts.delete(camera)) return;
    }
    end();
  });
}

export function requestAssistantCameraPermission(
  capture: CameraCapture,
  camera: typeof import("expo-camera").Camera,
  onGranted: () => void,
) {
  const android = Platform.OS === "android";
  let live = true;
  let focused = true;
  let granted = false;

  // Permission can resolve before resume. The Android preview also requires
  // window focus, which can return after the Activity is active.
  function approveWhenVisible() {
    if (!live || !granted || !focused || AppState.currentState !== "active")
      return;
    cleanup();
    onGranted();
  }
  const listeners = [AppState.addEventListener("change", approveWhenVisible)];
  if (android) {
    listeners.push(
      AppState.addEventListener("blur", () => {
        focused = false;
      }),
      AppState.addEventListener("focus", () => {
        focused = true;
        approveWhenVisible();
      }),
    );
  }
  function cleanup() {
    if (!live) return;
    live = false;
    cameraPrompts.delete(capture);
    for (const listener of listeners) listener.remove();
  }

  async function request() {
    if (android) {
      const current = await camera.getCameraPermissionsAsync();
      if (current.granted || !current.canAskAgain) return current;
      if (!live || !focused || AppState.currentState !== "active") return;
      cameraPrompts.add(capture);
    }
    return camera.requestCameraPermissionsAsync();
  }
  void request()
    .catch(() => undefined)
    .then((permission) => {
      if (!live) return;
      cameraPrompts.delete(capture);
      if (!permission?.granted) {
        cleanup();
        capture.failed();
        return;
      }
      granted = true;
      approveWhenVisible();
    });
  return cleanup;
}
