import { describe, expect, it, vi } from "vitest";

vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: { workerSrc: "" },
  getDocument: vi.fn(),
}));

vi.mock("../../api/auth", () => ({
  getAccessToken: vi.fn(),
}));

vi.mock("../../utils/mediaUrl", () => ({
  buildContentAssetUrl: vi.fn(),
}));

import { installPdfJsCompatibilityPolyfills } from "./pdfDocumentLoader";

type PromiseCompat = PromiseConstructor & {
  withResolvers: <T>() => { promise: Promise<T>; resolve: (value: T) => void; reject: (reason?: unknown) => void };
  try: <T, U extends unknown[]>(callback: (...args: U) => T | PromiseLike<T>, ...args: U) => Promise<Awaited<T>>;
};

type UrlCompat = typeof URL & { parse: (url: string | URL, base?: string | URL) => URL | null };

type Uint8ArrayCompat = Uint8Array & { toHex: () => string };

type MapCompat<K, V> = Map<K, V> & { getOrInsertComputed: (key: K, callback: (key: K) => V) => V };

type WeakMapCompat<K extends object, V> = WeakMap<K, V> & { getOrInsertComputed: (key: K, callback: (key: K) => V) => V };

type MathCompat = Math & { sumPrecise: (values: Iterable<number>) => number };

type ArrayBufferCompat = ArrayBuffer & { transferToFixedLength: (newByteLength?: number) => ArrayBuffer };

type ReadableStreamCompat<T> = ReadableStream<T> & AsyncIterable<T>;
type ReadableStreamPrototypeCompat = ReadableStream<unknown> & {
  [Symbol.asyncIterator]?: () => AsyncIterator<unknown>;
};

describe("installPdfJsCompatibilityPolyfills", () => {
  it("installs the compatibility APIs pdf.js needs on older Android WebViews", async () => {
    const readableStreamPrototype = ReadableStream.prototype as ReadableStreamPrototypeCompat;
    const originalReadableStreamAsyncIterator = readableStreamPrototype[Symbol.asyncIterator];
    Object.defineProperty(readableStreamPrototype, Symbol.asyncIterator, {
      value: undefined,
      configurable: true,
      writable: true,
    });

    installPdfJsCompatibilityPolyfills();

    const promiseCompat = Promise as PromiseCompat;
    const resolvers = promiseCompat.withResolvers<string>();
    resolvers.resolve("ok");
    await expect(resolvers.promise).resolves.toBe("ok");
    await expect(promiseCompat.try((value: string) => value.toUpperCase(), "pdf")).resolves.toBe("PDF");
    expect((URL as UrlCompat).parse("/asset", "https://example.test")?.href).toBe("https://example.test/asset");
    expect((new Uint8Array([15, 255]) as Uint8ArrayCompat).toHex()).toBe("0fff");
    expect((new Map<string, number>() as MapCompat<string, number>).getOrInsertComputed("page", () => 3)).toBe(3);
    expect((new WeakMap<object, number>() as WeakMapCompat<object, number>).getOrInsertComputed({}, () => 7)).toBe(7);
    expect((Math as MathCompat).sumPrecise([0.1, 0.2])).toBeCloseTo(0.3);
    expect((new ArrayBuffer(4) as ArrayBufferCompat).transferToFixedLength(2).byteLength).toBe(2);

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.enqueue(new Uint8Array([3]));
        controller.close();
      },
    }) as ReadableStreamCompat<Uint8Array>;
    const chunks: number[][] = [];
    for await (const chunk of stream) {
      chunks.push(Array.from(chunk));
    }
    expect(chunks).toEqual([[1, 2], [3]]);

    Object.defineProperty(readableStreamPrototype, Symbol.asyncIterator, {
      value: originalReadableStreamAsyncIterator,
      configurable: true,
      writable: true,
    });
  });
});
