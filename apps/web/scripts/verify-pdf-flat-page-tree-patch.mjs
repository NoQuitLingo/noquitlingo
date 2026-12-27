const PDF_PAGE_COUNT = 12;
const RANGE_CHUNK_SIZE = 512;
const MAX_TRUSTED_RANGE_REQUESTS = 6;

export const installPdfJsNodePolyfills = () => {
  if (typeof Promise.try !== "function") {
    Promise.try = (callback, ...args) =>
      new Promise((resolve) => resolve(callback(...args)));
  }

  globalThis.DOMMatrix ??= class DOMMatrix {};
  globalThis.ImageData ??= class ImageData {};
  globalThis.Path2D ??= class Path2D {};

  const installComputedLookup = (prototype) => {
    if (typeof prototype.getOrInsertComputed === "function") return;
    Object.defineProperty(prototype, "getOrInsertComputed", {
      value(key, callback) {
        if (this.has(key)) return this.get(key);
        const value = callback(key);
        this.set(key, value);
        return value;
      },
      configurable: true,
      writable: true,
    });
  };
  installComputedLookup(Map.prototype);
  installComputedLookup(WeakMap.prototype);

  if (typeof Math.sumPrecise !== "function") {
    Math.sumPrecise = (values) => {
      let sum = 0;
      for (const value of values) sum += value;
      return sum;
    };
  }
  if (typeof Uint8Array.prototype.toHex !== "function") {
    Object.defineProperty(Uint8Array.prototype, "toHex", {
      value() {
        return Array.from(this, (byte) =>
          byte.toString(16).padStart(2, "0"),
        ).join("");
      },
      configurable: true,
      writable: true,
    });
  }
};

export const buildFlatPageTreePdf = () => {
  const objects = new Map();
  const pageObjectIds = Array.from(
    { length: PDF_PAGE_COUNT },
    (_, index) => 3 + index * 2,
  );
  objects.set(1, "<< /Type /Catalog /Pages 2 0 R >>");
  objects.set(
    2,
    `<< /Type /Pages /Count ${PDF_PAGE_COUNT} /Kids [${pageObjectIds
      .map((id) => `${id} 0 R`)
      .join(" ")}] >>`,
  );
  pageObjectIds.forEach((pageObjectId, index) => {
    objects.set(
      pageObjectId,
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 320] /Resources << >> >>",
    );
    const filler = String.fromCharCode(65 + (index % 26)).repeat(2048);
    objects.set(
      pageObjectId + 1,
      `<< /Length ${filler.length} >>\nstream\n${filler}\nendstream`,
    );
  });

  let pdf = "%PDF-1.7\n";
  const offsets = new Map();
  for (const [objectId, body] of objects) {
    offsets.set(objectId, pdf.length);
    pdf += `${objectId} 0 obj\n${body}\nendobj\n`;
  }
  const xrefOffset = pdf.length;
  const objectCount = Math.max(...objects.keys()) + 1;
  pdf += `xref\n0 ${objectCount}\n`;
  pdf += "0000000000 65535 f \n";
  for (let objectId = 1; objectId < objectCount; objectId += 1) {
    pdf += `${String(offsets.get(objectId)).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objectCount} /Root 1 0 R >>\n`;
  pdf += `startxref\n${xrefOffset}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
};

export const verifyPdfFlatPageTreePatch = async () => {
  installPdfJsNodePolyfills();
  const originalWarn = console.warn;
  console.warn = (message, ...args) => {
    if (String(message).includes("Please use the `legacy` build")) return;
    originalWarn(message, ...args);
  };
  let pdfjs;
  try {
    pdfjs = await import("pdfjs-dist/build/pdf.mjs");
  } finally {
    console.warn = originalWarn;
  }
  const { getDocument, PDFDataRangeTransport } = pdfjs;
  const bytes = buildFlatPageTreePdf();

  class CountingRangeTransport extends PDFDataRangeTransport {
    constructor() {
      super(bytes.length, bytes.slice(0, 256), true);
      this.requests = [];
    }

    requestDataRange(begin, end) {
      this.requests.push([begin, end]);
      queueMicrotask(() => this.onDataRange(begin, bytes.slice(begin, end)));
    }
  }

  const loadWithPolicyPageCount = async (pageCount) => {
    const range = new CountingRangeTransport();
    const loadingTask = getDocument({
      range,
      disableStream: true,
      disableAutoFetch: true,
      rangeChunkSize: RANGE_CHUNK_SIZE,
      noQuitLingoVerifiedFlatPageTree: { pageCount },
      verbosity: 0,
    });
    try {
      const documentProxy = await loadingTask.promise;
      await documentProxy.getPage(Math.ceil(PDF_PAGE_COUNT / 2));
    } finally {
      await loadingTask.destroy();
    }
    return range.requests.length;
  };

  const trustedRequestCount = await loadWithPolicyPageCount(PDF_PAGE_COUNT);
  if (trustedRequestCount > MAX_TRUSTED_RANGE_REQUESTS) {
    throw new Error(
      `verified flat page lookup used ${trustedRequestCount} ranges; expected at most ${MAX_TRUSTED_RANGE_REQUESTS}`,
    );
  }

  // A stale or malformed attestation must still open through stock traversal.
  await loadWithPolicyPageCount(PDF_PAGE_COUNT + 1);
  return trustedRequestCount;
};

/** Exercise the installed display build, not a mocked getDocument call. */
export const verifyPdfHttpFetchPatch = async () => {
  installPdfJsNodePolyfills();
  const { getDocument } = await import("pdfjs-dist/build/pdf.mjs");
  const bytes = buildFlatPageTreePdf();
  const url = "https://pdf-fetch.test/document";
  const requests = [];
  const task = getDocument({
    url,
    httpHeaders: { Authorization: "Bearer synthetic-test-token" },
    disableStream: true,
    disableAutoFetch: true,
    rangeChunkSize: RANGE_CHUNK_SIZE,
    noQuitLingoVerifiedFlatPageTree: { pageCount: PDF_PAGE_COUNT },
    verbosity: 0,
    noQuitLingoFetch: async (input, options) => {
      if (String(input) !== url || options.method !== "GET") {
        throw new Error("PDF fetch callback changed the document request");
      }
      const headers = new Headers(options.headers);
      if (headers.get("Authorization") !== "Bearer synthetic-test-token") {
        throw new Error("PDF fetch callback lost the caller's headers");
      }
      const range = headers.get("Range");
      requests.push({ range, signal: options.signal });
      const match = range?.match(/^bytes=([0-9]+)-([0-9]+)$/);
      if (range && !match) throw new Error("Unexpected PDF Range request");
      const begin = match ? Number(match[1]) : 0;
      const end = match
        ? Math.min(Number(match[2]) + 1, bytes.length)
        : bytes.length;
      const response = new Response(bytes.slice(begin, end), {
        status: match ? 206 : 200,
        headers: {
          "Content-Type": "application/pdf",
          "Content-Length": String(end - begin),
          "Accept-Ranges": "bytes",
          "Content-Encoding": "identity",
          ...(match
            ? { "Content-Range": `bytes ${begin}-${end - 1}/${bytes.length}` }
            : {}),
        },
      });
      Object.defineProperty(response, "url", { value: url });
      return response;
    },
  });
  try {
    const document = await task.promise;
    await document.getPage(Math.ceil(PDF_PAGE_COUNT / 2));
  } finally {
    await task.destroy();
  }
  if (
    !requests.some((request) => request.range === null) ||
    !requests.some((request) => request.range !== null) ||
    requests.some((request) => !(request.signal instanceof AbortSignal))
  ) {
    throw new Error(
      "PDF display build did not delegate full and Range reads with cancellation",
    );
  }
  return requests.length;
};
