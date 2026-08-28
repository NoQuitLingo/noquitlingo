const PDF_PAGE_COUNT = 12;
const RANGE_CHUNK_SIZE = 512;
const MAX_TRUSTED_RANGE_REQUESTS = 6;

const installPdfJsNodePolyfills = () => {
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

const buildFlatPageTreePdf = () => {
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
      lumoraVerifiedFlatPageTree: { pageCount },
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
