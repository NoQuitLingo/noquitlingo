import { useEffect, useRef } from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  cameraThumbnailSize,
  type CameraCapture,
} from "@noquitlingo/shared/assistant";
import { nextCameraFrame } from "./nextCameraFrame";

/** Mounted only by the separate Share camera gesture. This stream never includes audio. */
export function WebCameraPreview({
  capture,
  startOnProviderEdge = false,
}: {
  capture: CameraCapture;
  startOnProviderEdge?: boolean;
}) {
  const { t } = useI18n();
  const element = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = element.current;
    if (!video || capture.signal.aborted) return;
    const lifetime = new AbortController();
    let stream: MediaStream | undefined;
    let detach: (() => void) | undefined;
    let status: PermissionStatus | undefined;
    const stop = () => {
      lifetime.abort();
      detach?.();
      if (status) status.onchange = null;
      for (const track of stream?.getTracks() ?? []) {
        track.onended = null;
        track.stop();
      }
      video.srcObject = null;
    };
    const hide = () => {
      if (document.hidden) capture.failed(true);
    };
    capture.signal.addEventListener("abort", stop, { once: true });
    document.addEventListener("visibilitychange", hide);
    async function open(preview: HTMLVideoElement) {
      if (document.hidden || !preview.requestVideoFrameCallback)
        throw Error("camera_unavailable");
      const edge = capture.limits.max_edge;
      const source = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: edge },
          height: { ideal: edge },
          // Preview rate only. The shared scheduler still owns the one-second wire limit.
          frameRate: startOnProviderEdge
            ? { ideal: 30 }
            : { ideal: 5, max: 10 },
        },
      });
      if (lifetime.signal.aborted) {
        source.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = source;
      const track = source.getVideoTracks()[0];
      if (!track || track.readyState !== "live") throw Error("no_camera");
      track.onended = () => capture.failed(true);
      preview.srcObject = source;
      await preview.play();
      if (lifetime.signal.aborted) return;
      // Electron may not expose the actual grant through Permissions.
      void navigator.permissions
        ?.query({ name: "camera" as PermissionName })
        .then((p) => {
          if (lifetime.signal.aborted) return;
          if (p.state === "denied") return capture.failed(true);
          if (p.state !== "granted") return;
          status = p;
          p.onchange = () => {
            if (!lifetime.signal.aborted && p.state !== "granted")
              capture.failed(true);
          };
        })
        .catch(() => {});
      const { width, height } = cameraThumbnailSize;
      const tiny = document.createElement("canvas");
      tiny.width = width;
      tiny.height = height;
      const pixels = tiny.getContext("2d", { willReadFrequently: true });
      if (!pixels) throw Error("no_canvas");
      detach = capture.attach(
        async (current) => {
          const live = () =>
            current() &&
            !lifetime.signal.aborted &&
            !document.hidden &&
            track.readyState === "live";
          if (!live()) return null;
          const capturedAt = await nextCameraFrame(
            preview,
            lifetime.signal,
            live,
          );
          if (
            capturedAt === null ||
            !live() ||
            preview.readyState < 2 ||
            !preview.videoWidth ||
            !preview.videoHeight
          )
            return null;
          const scale = Math.min(
            1,
            edge / Math.max(preview.videoWidth, preview.videoHeight),
          );
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(preview.videoWidth * scale));
          canvas.height = Math.max(1, Math.round(preview.videoHeight * scale));
          const ctx = canvas.getContext("2d");
          if (!ctx) throw Error("no_canvas");
          ctx.drawImage(preview, 0, 0, canvas.width, canvas.height);
          return {
            capturedAt,
            width: canvas.width,
            height: canvas.height,
            thumbnail: () => {
              pixels.drawImage(canvas, 0, 0, width, height);
              return pixels.getImageData(0, 0, width, height).data;
            },
            jpeg: () => {
              const prefix = "data:image/jpeg;base64,";
              const encoded = canvas.toDataURL("image/jpeg", 0.6);
              if (!encoded.startsWith(prefix))
                throw Error("unsupported_encoder");
              return encoded.slice(prefix.length);
            },
          };
        },
        { startOnProviderEdge },
      );
    }
    // A Strict Mode mount probe must not ask for a second camera stream.
    queueMicrotask(() => {
      if (!lifetime.signal.aborted)
        void open(video).catch(() => {
          if (!lifetime.signal.aborted) capture.failed();
        });
    });
    return () => {
      document.removeEventListener("visibilitychange", hide);
      capture.signal.removeEventListener("abort", stop);
      stop();
    };
  }, [capture, startOnProviderEdge]);
  return (
    <video
      ref={element}
      aria-label={t("settings:liveAssistant.cameraPreview")}
      muted
      playsInline
      className="pointer-events-none absolute inset-0 h-full w-full object-contain"
    />
  );
}
