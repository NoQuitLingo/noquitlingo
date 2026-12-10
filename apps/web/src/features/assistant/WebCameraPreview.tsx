import { useEffect, useRef } from "react";
import { cameraThumbnailSize, type CameraCapture } from "@lumoralingo/shared/assistant";

/** Mounted only by the separate Share camera gesture. This stream never includes audio. */
export function WebCameraPreview({ capture }: { capture: CameraCapture }) {
  const element = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = element.current;
    if (!video || capture.signal.aborted) return;
    let stream: MediaStream | undefined, detach: (() => void) | undefined;
    let status: PermissionStatus | undefined, disposed = false;
    const stop = () => {
      disposed = true;
      detach?.();
      if (status) status.onchange = null;
      for (const track of stream?.getTracks() ?? []) { track.onended = null; track.stop(); }
      video.srcObject = null;
    };
    const hide = () => { if (document.hidden) capture.failed(true); };
    capture.signal.addEventListener("abort", stop, { once: true });
    document.addEventListener("visibilitychange", hide);
    async function open(preview: HTMLVideoElement) {
      if (document.hidden) throw Error("not_visible");
      const edge = capture.limits.max_edge;
      const source = await navigator.mediaDevices.getUserMedia({
        audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: edge },
          height: { ideal: edge }, frameRate: { ideal: 5, max: 10 } },
      });
      if (disposed) { source.getTracks().forEach(t => t.stop()); return; }
      stream = source;
      const track = source.getVideoTracks()[0];
      if (!track) throw Error("no_camera");
      track.onended = () => capture.failed(true);
      preview.srcObject = source;
      await preview.play();
      if (disposed) return;
      // Some engines (including Electron) don't expose the actual grant through Permissions.
      void navigator.permissions?.query({ name: "camera" as PermissionName }).then(p => {
        if (disposed || p.state !== "granted") return;
        status = p; p.onchange = () => { if (p.state !== "granted") capture.failed(true); };
      }).catch(() => {});
      const { width, height } = cameraThumbnailSize;
      const tiny = document.createElement("canvas");
      tiny.width = width; tiny.height = height;
      const pixels = tiny.getContext("2d", {willReadFrequently:true});
      if (!pixels) throw Error("no_canvas");
      detach = capture.attach(async current => {
        if (!current() || disposed || document.hidden || track.readyState !== "live"
          || preview.readyState < 2 || !preview.videoWidth || !preview.videoHeight) return null;
        const capturedAt = performance.now();
        const scale = Math.min(1, edge / Math.max(preview.videoWidth, preview.videoHeight));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(preview.videoWidth * scale));
        canvas.height = Math.max(1, Math.round(preview.videoHeight * scale));
        const ctx = canvas.getContext("2d");
        if (!ctx) throw Error("no_canvas");
        ctx.drawImage(preview, 0, 0, canvas.width, canvas.height);
        pixels.drawImage(canvas, 0, 0, width, height);
        return { capturedAt, width: canvas.width, height: canvas.height,
          thumbnail: pixels.getImageData(0, 0, width, height).data, jpeg: () => {
          const prefix = "data:image/jpeg;base64,", encoded = canvas.toDataURL("image/jpeg", 0.6);
          if (!encoded.startsWith(prefix)) throw Error("unsupported_encoder");
          return encoded.slice(prefix.length);
        } };
      });
    }
    void open(video).catch(() => { if (!disposed) capture.failed(); });
    return () => {
      document.removeEventListener("visibilitychange", hide);
      capture.signal.removeEventListener("abort", stop);
      stop();
    };
  }, [capture]);
  return <video ref={element} aria-label="Live camera preview" muted playsInline className="pointer-events-none absolute inset-0 h-full w-full object-cover" />;
}
