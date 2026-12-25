import assert from "node:assert/strict";
import {
  buildFlatPageTreePdf,
  installPdfJsNodePolyfills,
} from "./verify-pdf-flat-page-tree-patch.mjs";

/** Real installed display/worker behavior, including the bounded GET fallback. */
export const verifyPdfHeadProbePatch = async () => {
  installPdfJsNodePolyfills();
  const { getDocument } = await import("pdfjs-dist/build/pdf.mjs");
  const bytes = buildFlatPageTreePdf();
  const url = "https://pdf-head.test/document";
  const results = [];
  for (const scenario of [
    "range",
    "small",
    "no-range",
    "405",
    "501",
    "403",
    "500",
    "network",
  ]) {
    const requests = [];
    const task = getDocument({
      url,
      httpHeaders: { Authorization: "Bearer synthetic-token" },
      disableStream: true,
      disableAutoFetch: true,
      rangeChunkSize: scenario === "small" ? bytes.length : 512,
      noQuitLingoUseHeadProbe: true,
      noQuitLingoVerifiedFlatPageTree: { pageCount: 12 },
      verbosity: 0,
      noQuitLingoFetch: async (input, options) => {
        assert.equal(String(input), url);
        const headers = new Headers(options.headers);
        assert.equal(headers.get("Authorization"), "Bearer synthetic-token");
        assert.ok(options.signal instanceof AbortSignal);
        const range = headers.get("Range");
        const head = options.method === "HEAD";
        requests.push({ method: options.method, range });
        if (head) {
          assert.equal(range, null);
          if (scenario === "network")
            throw new TypeError("Synthetic network failure");
        } else assert.equal(options.method, "GET");
        const match = range?.match(/^bytes=([0-9]+)-([0-9]+)$/);
        assert.ok(!range || match);
        const begin = match ? Number(match[1]) : 0;
        const end = match
          ? Math.min(Number(match[2]) + 1, bytes.length)
          : bytes.length;
        const response = new Response(head ? null : bytes.slice(begin, end), {
          status:
            head && /^\d+$/.test(scenario)
              ? Number(scenario)
              : match
                ? 206
                : 200,
          headers: {
            "Content-Type": "application/pdf",
            "Content-Length": String(end - begin),
            "Accept-Ranges": scenario === "no-range" ? "none" : "bytes",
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
      if (["403", "500", "network"].includes(scenario)) {
        await assert.rejects(
          task.promise,
          scenario === "network"
            ? /Synthetic network failure/
            : { status: Number(scenario) },
        );
      } else {
        const document = await task.promise;
        assert.equal(document.numPages, 12);
        await document.getPage(6);
      }
    } finally {
      await task.destroy();
    }
    assert.equal(requests[0]?.method, "HEAD");
    assert.equal(requests.filter((x) => x.method === "HEAD").length, 1);
    const fullGets = requests.filter(
      (x) => x.method === "GET" && !x.range,
    ).length;
    if (scenario === "range") {
      assert.equal(
        fullGets,
        0,
        "HEAD probe must not start a competing full body",
      );
      assert.ok(requests.some((x) => x.range));
    } else if (["403", "500", "network"].includes(scenario)) {
      assert.equal(
        requests.length,
        1,
        "failure must not fall back/retry as GET",
      );
    } else
      assert.equal(
        fullGets,
        1,
        "unsupported capability must fall back exactly once",
      );
    results.push({ scenario, requests: requests.length, fullGets });
  }
  // Destruction during a pending HEAD must abort the real request and must not
  // create a full GET as a fallback. PDF.js does not promise that destruction
  // settles its public loading promise; await destroy(), not that promise.
  let resolveStarted;
  const started = new Promise((resolve) => {
    resolveStarted = resolve;
  });
  let headSignal;
  const methods = [];
  const pending = getDocument({
    url,
    disableStream: true,
    disableAutoFetch: true,
    noQuitLingoUseHeadProbe: true,
    verbosity: 0,
    noQuitLingoFetch: async (_input, options) => {
      methods.push(options.method);
      headSignal = options.signal;
      resolveStarted();
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener(
          "abort",
          () => reject(new Error("Cancelled synthetic HEAD")),
          { once: true },
        );
      });
    },
  });
  void pending.promise.catch(() => undefined);
  await started;
  await pending.destroy();
  assert.equal(headSignal.aborted, true);
  assert.deepEqual(methods, ["HEAD"]);
  return results;
};
