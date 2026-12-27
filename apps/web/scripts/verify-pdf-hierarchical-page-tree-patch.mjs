import assert from "node:assert/strict";
import { installPdfJsNodePolyfills } from "./verify-pdf-flat-page-tree-patch.mjs";

// Synthetic, deliberately scattered objects: no licensed/user book in the gate.
const PAGE_COUNT = 24;
const buildFixture = ({ wrongParent = false, wrongCount = false } = {}) => {
  const objects = new Map();
  const leaves = Array.from({ length: PAGE_COUNT }, (_, index) => ({
    ref: [6 + index * 3, 0],
    count: 1,
  }));
  const branches = [
    { ref: [3, 0], count: 2, kids: leaves.slice(0, 2) },
    { ref: [4, 0], count: 2, kids: leaves.slice(2, 4) },
    { ref: [5, 0], count: PAGE_COUNT - 4, kids: leaves.slice(4) },
  ];
  const root = { ref: [2, 0], count: PAGE_COUNT, kids: branches };
  objects.set(1, "<< /Type /Catalog /Pages 2 0 R >>");
  for (const node of [root, ...branches]) {
    objects.set(
      node.ref[0],
      `<< /Type /Pages /Count ${
        wrongCount && node === branches[2] ? node.count + 1 : node.count
      } /Kids [${node.kids.map((kid) => `${kid.ref[0]} 0 R`).join(" ")}] ${
        node === root
          ? "/MediaBox [0 0 240 320] /Resources << >>"
          : "/Parent 2 0 R"
      } >>`,
    );
  }
  leaves.forEach((leaf, index) => {
    const id = leaf.ref[0];
    const parent = index < 2 ? 3 : index < 4 ? 4 : 5;
    objects.set(
      id,
      `<< /Type /Page /Parent ${wrongParent && index === 0 ? 2 : parent} 0 R /Contents ${id + 1} 0 R >>`,
    );
    const contents = `q ${index / PAGE_COUNT} 0.5 0.25 rg 10 20 ${index + 30} 60 re f Q`;
    objects.set(
      id + 1,
      `<< /Length ${contents.length} >>\nstream\n${contents}\nendstream`,
    );
    const filler = "x".repeat(4096);
    objects.set(
      id + 2,
      `<< /Length ${filler.length} >>\nstream\n${filler}\nendstream`,
    );
  });
  let pdf = "%PDF-1.7\n";
  const offsets = new Map();
  for (const [id, body] of objects) {
    offsets.set(id, pdf.length);
    pdf += `${id} 0 obj\n${body}\nendobj\n`;
  }
  const xrefOffset = pdf.length;
  const count = Math.max(...objects.keys()) + 1;
  pdf += `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let id = 1; id < count; id++) {
    pdf += `${String(offsets.get(id)).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return {
    bytes: new TextEncoder().encode(pdf),
    policy: { pageCount: PAGE_COUNT, root },
  };
};

export const verifyPdfHierarchicalPageTreePatch = async () => {
  installPdfJsNodePolyfills();
  const { getDocument, PDFDataRangeTransport } =
    await import("pdfjs-dist/build/pdf.mjs");
  const load = async (fixture, policy) => {
    const { bytes } = fixture;
    const requests = [];
    class Transport extends PDFDataRangeTransport {
      constructor() {
        super(bytes.length, bytes.slice(0, 256), true);
      }
      requestDataRange(begin, end) {
        requests.push([begin, end]);
        queueMicrotask(() => this.onDataRange(begin, bytes.slice(begin, end)));
      }
    }
    const task = getDocument({
      range: new Transport(),
      disableStream: true,
      disableAutoFetch: true,
      rangeChunkSize: 512,
      noQuitLingoVerifiedPageTree: policy,
      verbosity: 0,
    });
    try {
      const document = await task.promise;
      const startupRequests = requests.length;
      const pages = [];
      // Both boundaries, every branch, and a middle/resume target. Inherited
      // geometry/resources and drawing operators must remain identical.
      for (const number of [1, 3, 12, PAGE_COUNT]) {
        const page = await document.getPage(number);
        const operators = await page.getOperatorList();
        const text = await page.getTextContent();
        pages.push({
          number,
          ref: page.ref,
          view: page.view,
          rotate: page.rotate,
          fnArray: operators.fnArray,
          argsArray: operators.argsArray,
          text: text.items,
        });
      }
      return {
        numPages: document.numPages,
        pages,
        startupRequests,
        requests: requests.length,
      };
    } finally {
      await task.destroy();
    }
  };
  const fixture = buildFixture();
  const stock = await load(fixture);
  const trusted = await load(fixture, fixture.policy);
  const equivalent = (actual, expected) => {
    assert.deepEqual(
      actual.pages,
      expected.pages,
      "verified lookup changed page rendering inputs",
    );
    assert.equal(actual.numPages, expected.numPages);
  };
  equivalent(trusted, stock);
  assert.ok(
    trusted.startupRequests <= 6,
    `nested document startup read ${trusted.startupRequests} ranges`,
  );
  assert.ok(
    trusted.requests < stock.requests / 2,
    "nested lookup did not avoid sibling page reads",
  );
  assert.deepEqual(
    trusted.pages.map((page) => page.view),
    Array(4).fill([0, 0, 240, 320]),
  );

  const mutations = [
    (policy) => {
      policy.root.ref = [99, 0];
    },
    (policy) => {
      policy.root.kids[0].ref = [99, 0];
    },
    (policy) => {
      policy.root.kids[2].kids.reverse();
    },
    (policy) => {
      policy.root.kids[0].kids[0].ref = [99, 0];
    },
    (policy) => {
      policy.root.kids[0].count = 1;
      policy.root.kids[1].count = 3;
    },
    (policy) => {
      policy.root.kids[0].kids[0].ref = [2, 0];
    },
    (policy) => {
      policy.root.kids = [policy.root];
    },
    (policy) => {
      policy.root.ref = [2, 65536];
    },
    (policy) => {
      policy.root.kids = [];
    },
    (policy) => {
      let root = { ref: [100, 0], count: PAGE_COUNT, kids: policy.root.kids };
      for (let i = 0; i < 17; i++)
        root = { ref: [101 + i, 0], count: PAGE_COUNT, kids: [root] };
      policy.root = root;
    },
    (policy) => {
      policy.pageCount = 4096;
      policy.root = {
        ref: [2, 0],
        count: 4096,
        kids: Array.from({ length: 4096 }, (_, i) => ({
          ref: [i + 3, 0],
          count: 1,
        })),
      };
    },
  ];
  for (const mutate of mutations) {
    const policy = structuredClone(fixture.policy);
    mutate(policy);
    equivalent(await load(fixture, policy), stock);
  }
  // Valid proof but altered document ancestry/counts: never trust the proof in
  // place of checking the selected actual PDF dictionaries.
  for (const fault of [{ wrongParent: true }, { wrongCount: true }]) {
    const altered = buildFixture(fault);
    equivalent(await load(altered, altered.policy), await load(altered));
  }
  return {
    stockRanges: stock.requests,
    verifiedRanges: trusted.requests,
    stockStartupRanges: stock.startupRequests,
    verifiedStartupRanges: trusted.startupRequests,
  };
};
