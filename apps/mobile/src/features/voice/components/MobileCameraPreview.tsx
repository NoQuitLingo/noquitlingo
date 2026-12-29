import { useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { Camera, CameraView } from "expo-camera";
import { File } from "expo-file-system";
import {
  AlphaType,
  ColorType,
  FilterMode,
  ImageFormat,
  MipmapMode,
  Skia,
  type SkImage,
} from "@shopify/react-native-skia";
import {
  cameraThumbnailSize,
  type CameraCapture,
} from "@noquitlingo/shared/assistant";
import {
  AssistantCameraView,
  type AssistantCameraHandle,
} from "../../../../modules/assistant-camera";
import { requestAssistantCameraPermission } from "../mobileAssistantAppState";

function withJpeg<T>(jpeg: string, read: (image: SkImage) => T) {
  const data = Skia.Data.fromBase64(jpeg);
  try {
    const image = Skia.Image.MakeImageFromEncoded(data);
    if (!image) throw Error("camera_decode_failed");
    try {
      return read(image);
    } finally {
      image.dispose();
    }
  } finally {
    data.dispose();
  }
}

function thumbnail(jpeg: string) {
  const { width, height } = cameraThumbnailSize;
  return withJpeg(jpeg, (image) => {
    const surface = Skia.Surface.Make(width, height);
    if (!surface) throw Error("camera_sample_failed");
    try {
      const canvas = surface.getCanvas();
      canvas.drawImageRectOptions(
        image,
        Skia.XYWHRect(0, 0, image.width(), image.height()),
        Skia.XYWHRect(0, 0, width, height),
        FilterMode.Linear,
        MipmapMode.None,
      );
      surface.flush();
      const pixels = canvas.readPixels(0, 0, {
        width,
        height,
        colorType: ColorType.RGBA_8888,
        alphaType: AlphaType.Unpremul,
      });
      if (!(pixels instanceof Uint8Array)) throw Error("camera_sample_failed");
      return pixels;
    } finally {
      surface.dispose();
    }
  });
}

function fitCameraJpeg(
  image: SkImage,
  limits: CameraCapture["limits"],
  preferredEdge: number = limits.max_edge,
) {
  // A requested preview size doesn't bound the actual still or encoded bytes.
  const w = image.width(),
    h = image.height();
  const longest = Math.max(w, h);
  const edge = Math.min(preferredEdge, limits.max_edge, longest);
  const maxBase64 = 4 * Math.floor(limits.max_bytes / 3);
  for (const target of [edge, Math.max(1, Math.floor(edge / 2))]) {
    const width = Math.max(1, Math.round((w * target) / longest));
    const height = Math.max(1, Math.round((h * target) / longest));
    const surface = Skia.Surface.Make(width, height);
    if (!surface) throw Error("camera_sample_failed");
    try {
      surface
        .getCanvas()
        .drawImageRectOptions(
          image,
          Skia.XYWHRect(0, 0, w, h),
          Skia.XYWHRect(0, 0, width, height),
          FilterMode.Linear,
          MipmapMode.None,
        );
      surface.flush();
      const pixels = surface.makeImageSnapshot();
      try {
        const jpeg = pixels.encodeToBase64(ImageFormat.JPEG, 60);
        if (!jpeg) throw Error("camera_encoding_failed");
        if (jpeg.length <= maxBase64) return { width, height, jpeg };
      } finally {
        pixels.dispose();
      }
    } finally {
      surface.dispose();
    }
  }
  throw Error("invalid_camera_size");
}

async function captureJpeg(
  camera: CameraView,
  current: () => boolean,
  capture: CameraCapture,
) {
  const { limits } = capture;
  const ios = Platform.OS === "ios";
  // Use the processed photo API: iOS PictureRef.savePictureAsync returns "url",
  // not the advertised "uri". Android's ref path also truncates quality 0.6 to 0.
  const photo = await camera.takePictureAsync({
    exif: false,
    shutterSound: false,
    quality: 0.6,
    skipProcessing: false,
    base64: !ios,
  });
  const file = new File(photo.uri);
  try {
    if (!current()) return null;
    if (
      !ios &&
      photo.base64 &&
      Math.max(photo.width, photo.height) <= limits.max_edge &&
      photo.base64.length <= 4 * Math.floor(limits.max_bytes / 3)
    )
      return { width: photo.width, height: photo.height, jpeg: photo.base64 };
    // CameraX may select a larger supported size. Fit the same exposure rather
    // than closing the share, taking a second photo or sending an oversized JPEG.
    if (!ios) capture.trace("photo_resized");
    const data = await Skia.Data.fromURI(file.uri);
    try {
      if (!current()) return null;
      const image = Skia.Image.MakeImageFromEncoded(data);
      if (!image) throw Error("camera_decode_failed");
      try {
        return fitCameraJpeg(image, limits);
      } finally {
        image.dispose();
      }
    } finally {
      data.dispose();
    }
  } finally {
    file.delete();
  }
}

/** Mounted only after the user explicitly chooses to share the camera. */
export function MobileCameraPreview({
  capture,
  label = "Live camera preview",
  liveFrameMode,
}: {
  capture: CameraCapture;
  label?: string;
  liveFrameMode?: "speech" | "continuous";
}) {
  const [unsupportedClock, setUnsupportedClock] = useState(false);
  // The Android live view waits for STREAMING and a fresh exposure. Expo's
  // photo view reports OPEN, which can precede a usable still capture.
  const LiveView =
    !unsupportedClock && (Platform.OS === "android" || liveFrameMode)
      ? AssistantCameraView
      : null;
  const liveView = useRef<AssistantCameraHandle>(null);
  const view = useRef<CameraView>(null);
  const [approved, setApproved] = useState<CameraCapture | null>(null);
  const [ready, setReady] = useState<CameraCapture | null>(null);
  useEffect(() => {
    if (capture.signal.aborted) return;
    const cancelRequest = requestAssistantCameraPermission(
      capture,
      Camera,
      () => setApproved(capture),
    );
    const stop = () => {
      cancelRequest();
      void liveView.current?.stop().catch(() => {});
      void view.current?.pausePreview().catch(() => {});
    };
    capture.signal.addEventListener("abort", stop, { once: true });
    return () => {
      stop();
      capture.signal.removeEventListener("abort", stop);
    };
  }, [capture]);

  useEffect(() => {
    if (ready !== capture || capture.signal.aborted) return;
    // The shared scheduler owns both speech-triggered and continuous sampling.
    const continuous = liveFrameMode === "continuous";
    capture.trace(LiveView ? "native_ready" : "photo_ready");
    let notReadyMisses = 0;
    let firstPhoto = true;
    return capture.attach(
      async (current) => {
        const foreground = () =>
          current() && AppState.currentState === "active";
        if (!foreground()) return null;
        const source = liveView.current;
        if (LiveView && !source) return null;
        // The live view checks native permission and foreground state both when
        // requesting the next frame and when delivering it. No cached preview.
        if (!source) {
          const permission = await Camera.getCameraPermissionsAsync();
          if (!permission.granted) {
            capture.failed(true);
            return null;
          }
          if (!foreground() || !view.current) return null;
        }
        const capturedAt = performance.now();
        const image = await (
          source
            ? source.captureNextFrame()
            : captureJpeg(view.current!, foreground, capture)
        ).catch((error) => {
          if (error?.code === "ERR_CAMERA_REVOKED") {
            capture.failed(true);
            return null;
          }
          // Only retry startup on the same photo view. The next scheduled
          // request rechecks permission, visibility and the share lifetime.
          const openingMiss =
            Platform.OS === "android" &&
            !source &&
            firstPhoto &&
            error?.code === "ERR_IMAGE_CAPTURE_FAILED";
          const iosNotReady =
            Platform.OS === "ios" &&
            (error?.code === "ERR_CAMERA_NOT_READY" ||
              error?.code === "ERR_CAMERA_OUTPUT_NOT_READY");
          if (
            (openingMiss || iosNotReady) &&
            foreground() &&
            ++notReadyMisses <= (openingMiss ? 1 : 2)
          ) {
            capture.trace("photo_retry");
            return null;
          }
          throw error;
        });
        if (!image || !foreground()) return null;
        notReadyMisses = 0;
        firstPhoto = false;
        let { width, height, jpeg } = image;
        if (Math.max(width, height) > capture.limits.max_edge)
          throw Error("unsupported_camera_resolution");
        if (!jpeg) throw Error("camera_encoding_failed");
        // A JPEG shares the ordered socket with the mic. After a gap, shrink
        // large frames from this same exposure, never take another picture.
        if (
          capture.reduceFrame &&
          Math.max(width, height) > 320 &&
          jpeg.length > 12 * 1024
        ) {
          const reduced = withJpeg(jpeg, (source) =>
            fitCameraJpeg(source, capture.limits, 320),
          );
          if (reduced.jpeg.length < jpeg.length) {
            ({ width, height, jpeg } = reduced);
            capture.trace("frame_reduced");
          }
        }
        // Android defers comparison to the scheduler, which can skip it for
        // continuous sharing and distinguish thumbnail failures from capture.
        const sample =
          continuous || Platform.OS === "android"
            ? () => thumbnail(jpeg)
            : thumbnail(jpeg);
        return {
          capturedAt,
          width,
          height,
          thumbnail: sample,
          jpeg: () => jpeg,
        };
      },
      // GPT-Live detects speech on the mic callback. Never capture inline there.
      { startOnProviderEdge: !!LiveView && liveFrameMode === "speech" },
    );
  }, [ready, capture, LiveView, liveFrameMode]);

  if (approved !== capture || capture.signal.aborted) return null;
  if (LiveView)
    return (
      <LiveView
        ref={liveView}
        accessibilityLabel={label}
        style={{ flex: 1 }}
        onUnsupportedClock={
          Platform.OS === "android"
            ? () => {
                capture.trace("clock_fallback");
                setUnsupportedClock(true);
              }
            : undefined
        }
        onCameraReady={() => setReady(capture)}
        onMountError={() => capture.failed()}
      />
    );
  return (
    <CameraView
      ref={view}
      accessibilityLabel={label}
      style={{ flex: 1 }}
      facing="back"
      mode="picture"
      flash="off"
      animateShutter={false}
      mute
      pictureSize="640x480"
      onCameraReady={() => setReady(capture)}
      onMountError={() => capture.failed()}
    />
  );
}
