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

function thumbnail(jpeg: string) {
  const { width, height } = cameraThumbnailSize;
  const data = Skia.Data.fromBase64(jpeg);
  try {
    const image = Skia.Image.MakeImageFromEncoded(data);
    if (!image) throw Error("camera_decode_failed");
    try {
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
        if (!(pixels instanceof Uint8Array))
          throw Error("camera_sample_failed");
        return pixels;
      } finally {
        surface.dispose();
      }
    } finally {
      image.dispose();
    }
  } finally {
    data.dispose();
  }
}

function fitIosJpeg(image: SkImage, limits: CameraCapture["limits"]) {
  // The preview preset is not a bound on AVCapturePhotoOutput's actual still.
  const w = image.width(),
    h = image.height();
  const longest = Math.max(w, h);
  const edge = Math.min(limits.max_edge, longest);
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
  limits: CameraCapture["limits"],
) {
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
    if (!ios)
      return { width: photo.width, height: photo.height, jpeg: photo.base64 };
    // Decode the local file natively; never bridge a full-size iOS still as base64.
    const data = await Skia.Data.fromURI(file.uri);
    try {
      if (!current()) return null;
      const image = Skia.Image.MakeImageFromEncoded(data);
      if (!image) throw Error("camera_decode_failed");
      try {
        return fitIosJpeg(image, limits);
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
  const LiveView =
    liveFrameMode && !unsupportedClock ? AssistantCameraView : null;
  const liveView = useRef<AssistantCameraHandle>(null);
  const view = useRef<CameraView>(null);
  const [approved, setApproved] = useState<CameraCapture | null>(null);
  const [ready, setReady] = useState<CameraCapture | null>(null);
  useEffect(() => {
    let live = true;
    if (capture.signal.aborted) return;
    const stop = () => {
      live = false;
      void liveView.current?.stop().catch(() => {});
      void view.current?.pausePreview().catch(() => {});
    };
    capture.signal.addEventListener("abort", stop, { once: true });
    void Camera.requestCameraPermissionsAsync().then(
      (p) => {
        if (!live) return;
        if (p.granted) setApproved(capture);
        else capture.failed();
      },
      () => {
        if (live) capture.failed();
      },
    );
    return () => {
      stop();
      capture.signal.removeEventListener("abort", stop);
    };
  }, [capture]);

  useEffect(() => {
    if (ready !== capture || capture.signal.aborted) return;
    // The shared scheduler owns both speech-triggered and continuous sampling.
    const continuous = liveFrameMode === "continuous";
    let notReadyMisses = 0;
    return capture.attach(
      async (current) => {
        const foreground = () =>
          current() && AppState.currentState === "active";
        if (!foreground()) return null;
        const source = liveView.current;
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
            : captureJpeg(view.current!, foreground, capture.limits)
        ).catch((error) => {
          if (error?.code === "ERR_CAMERA_REVOKED") {
            capture.failed(true);
            return null;
          }
          // A mounted iOS preview may precede a ready photo output. Let the existing
          // scheduler take a fresh shot at its next eligible slot, not on a new timer.
          if (
            Platform.OS === "ios" &&
            (error?.code === "ERR_CAMERA_NOT_READY" ||
              error?.code === "ERR_CAMERA_OUTPUT_NOT_READY") &&
            ++notReadyMisses <= 2
          )
            return null;
          throw error;
        });
        if (!image || !foreground()) return null;
        notReadyMisses = 0;
        const { width, height, jpeg } = image;
        if (Math.max(width, height) > capture.limits.max_edge)
          throw Error("unsupported_camera_resolution");
        if (!jpeg) throw Error("camera_encoding_failed");
        // Continuous sharing never needs a scene-comparison thumbnail.
        const sample =
          continuous || (source && Platform.OS === "android")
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
      { startOnProviderEdge: !!LiveView && !continuous },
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
            ? () => setUnsupportedClock(true)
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
