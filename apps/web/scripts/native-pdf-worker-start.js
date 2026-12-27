/* global WORKER_URL */
// Only the APK's WebViewClient activates this script. Start the static, verified
// module alongside the reader. No credentials or document enter this worker
// until session admission and the ordinary cancellable document load.
window.noQuitLingoPdfWorker = new Promise((resolve) => {
  // Same-origin bootstrap, as in PDFWorker's module wrapper. Import directly
  // from the verified byte stream rather than copying it through a JS Blob.
  const url = URL.createObjectURL(
    new Blob([`await import(${JSON.stringify(WORKER_URL)})`], {
      type: "text/javascript",
    }),
  );
  let worker;
  try {
    worker = new Worker(url, { type: "module", credentials: "omit" });
  } catch {
    URL.revokeObjectURL(url);
    resolve(null);
    return;
  }
  const finish = (ready) => {
    clearTimeout(timer);
    URL.revokeObjectURL(url);
    worker.onmessage = worker.onerror = null;
    if (!ready) worker.terminate();
    resolve(ready ? worker : null);
  };
  // The external-port path skips PDFWorker's normal handshake. Sending
  // GetDocRequest before the module installs its listener loses the request.
  const timer = setTimeout(() => finish(false), 10_000);
  worker.onerror = () => finish(false);
  worker.onmessage = ({ data }) => {
    if (data?.action === "ready" && data.sourceName === "worker") finish(true);
  };
}).catch(() => null);
