import { useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { Camera, CameraView } from "expo-camera";
import { File } from "expo-file-system";
import { AlphaType, ColorType, FilterMode, MipmapMode, Skia } from "@shopify/react-native-skia";
import { cameraThumbnailSize, type CameraCapture } from "@lumoralingo/shared/assistant";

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
        canvas.drawImageRectOptions(image, Skia.XYWHRect(0, 0, image.width(), image.height()),
          Skia.XYWHRect(0, 0, width, height), FilterMode.Linear, MipmapMode.None);
        surface.flush();
        const pixels = canvas.readPixels(0, 0, { width, height, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Unpremul });
        if (!(pixels instanceof Uint8Array)) throw Error("camera_sample_failed");
        return pixels;
      } finally { surface.dispose(); }
    } finally { image.dispose(); }
  } finally { data.dispose(); }
}

async function captureJpeg(camera: CameraView, current: () => boolean, maxEdge: number) {
  const options = { exif: false, shutterSound: false, quality: 0.6, base64: true };
  if (Platform.OS === "android") {
    // expo-camera 57.0.6 PictureRef.savePictureAsync uses quality.toInt() * 100
    // (0 for 0.6). Processed capture rotates pixels, omits EXIF and uses (quality * 100).toInt().
    return camera.takePictureAsync({...options, skipProcessing: false});
  }
  const picture = await camera.takePictureAsync({pictureRef: true, exif: false, shutterSound: false});
  try {
    if (!current()) return null;
    if (Math.max(picture.width, picture.height) > maxEdge) throw Error("unsupported_camera_resolution");
    return await picture.savePictureAsync({quality: options.quality, base64: true});
  } finally { picture.release(); }
}

/** Only loaded after Share camera in a development build with the native module. */
export function MobileCameraPreview({ capture }: { capture: CameraCapture }) {
  const view = useRef<CameraView>(null);
  const [approved, setApproved] = useState<CameraCapture | null>(null);
  const [ready, setReady] = useState<CameraCapture | null>(null);
  useEffect(() => {
    let live = true;
    if (capture.signal.aborted) return;
    const stop = () => {
      live = false;
      void view.current?.pausePreview().catch(() => {});
    };
    capture.signal.addEventListener("abort", stop, { once: true });
    void Camera.requestCameraPermissionsAsync().then(p => {
      if (!live) return;
      if (p.granted) setApproved(capture); else capture.failed();
    }, () => { if (live) capture.failed(); });
    return () => { stop(); capture.signal.removeEventListener("abort", stop); };
  }, [capture]);

  useEffect(() => {
    if (ready !== capture || capture.signal.aborted) return;
    // The shared scheduler calls this only for Share or current speech. Do not
    // take photos to discover whether something moved during silence.
    return capture.attach(async current => {
      const foreground = () => current() && AppState.currentState === "active";
      if (!foreground()) return null;
      const permission = await Camera.getCameraPermissionsAsync();
      if (!permission.granted) { capture.failed(true); return null; }
      if (!foreground() || !view.current) return null;
      const capturedAt = performance.now();
      const image = await captureJpeg(view.current, foreground, capture.limits.max_edge);
      if (!image) return null;
      // Both Expo encoders write to app cache. Delete even if the turn ended mid-encode.
      new File(image.uri).delete();
      if (!foreground()) return null;
      const {width, height, base64: jpeg} = image;
      if (Math.max(width, height) > capture.limits.max_edge) throw Error("unsupported_camera_resolution");
      if (!jpeg) throw Error("camera_encoding_failed");
      return { capturedAt, width, height, thumbnail: thumbnail(jpeg), jpeg: () => jpeg };
    });
  }, [ready, capture]);

  if (approved !== capture || capture.signal.aborted) return null;
  return <CameraView ref={view} accessibilityLabel="Live camera preview"
    style={{ flex: 1 }} facing="back" mode="picture" flash="off" animateShutter={false} mute
    pictureSize="640x480" onCameraReady={() => setReady(capture)} onMountError={() => capture.failed()} />;
}
