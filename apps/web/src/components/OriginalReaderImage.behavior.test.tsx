import { webcrypto } from "node:crypto";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import type { ReactNode, SyntheticEvent } from "react";
import { authService } from "@noquitlingo/api";
import {
  ClientReadCache,
  MediaReadCache,
  createMemoryCacheStorage,
  type MediaStorage,
} from "@noquitlingo/shared/client-cache";
import CachedImage from "./CachedImage";
import OriginalReaderImage from "./OriginalReaderImage";
import { ImageBlock } from "./content/shared/ImageBlock";
import { TextContentRenderer } from "./content/renderers/TextContentRenderer";
import ReadingVirtualizedRenderer from "./reading/ReadingVirtualizedRenderer";
import PageReadingRenderer from "./reading/PageReadingRenderer";
import ReaderView from "./reading/ReaderView";
import {
  ComicReaderShell,
  type ComicPage,
} from "../views/comic/ComicReaderView";
import { buildContentImageUrl } from "../utils/mediaUrl";

const fixture = vi.hoisted(() => ({
  media: null as unknown as MediaReadCache,
  cache: null as unknown as ClientReadCache,
  intersections: new Map<Element, () => void>(),
}));
vi.mock("../lib/webClientCache", () => ({
  getWebMediaCache: () => fixture.media,
  getWebClientCache: () => fixture.cache,
}));
vi.mock("../utils/backendEndpoint", () => ({
  resolveBackendOrigin: () => "https://backend.test",
  resolveApiUrl: (path: string) => `https://backend.test${path}`,
}));
// Only virtual geometry is simulated; each mounted image uses the real hook,
// media coordinator, ImageReadSession, byte validation and Blob lease owner.
vi.mock("react-virtuoso", async () => {
  const React = await import("react");
  return {
    Virtuoso: React.forwardRef(function VirtualWindow(
      {
        itemContent,
        totalCount,
      }: {
        itemContent: (index: number) => ReactNode;
        totalCount: number;
      },
      ref,
    ) {
      const [start, setStart] = React.useState(0);
      React.useImperativeHandle(ref, () => ({ scrollToIndex: () => {} }));
      return (
        <div>
          {Array.from(
            { length: Math.min(2, totalCount - start) },
            (_, index) => (
              <div key={start + index}>{itemContent(start + index)}</div>
            ),
          )}
          <button onClick={() => setStart(Math.min(start + 2, totalCount - 1))}>
            Next virtual window
          </button>
        </div>
      );
    }),
  };
});

const backend = "https://backend.test";
const revision = "a".repeat(64);
const validator = "b".repeat(64);
const variant = `images/${"c".repeat(64)}`;
const comicRevision = `sha256:${revision}`;
const path = "Images/one.png";
const sourceId = "epub:logical-book@u8:1";
const delivery = (part = variant, rev = revision) =>
  `/api/content/delivery/image/42/${part}?${new URLSearchParams({ revision: rev })}`;
const original = `${backend}${delivery()}`;
const png = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
  ),
  (c) => c.charCodeAt(0),
);
const jpeg = new Uint8Array([255, 216, 255, 224, 0, 0, 0, 0, 0, 0, 0, 0]);
const imageResponse = (mime = "image/png", bytes = png) =>
  new Response(bytes, {
    headers: {
      "Content-Type": mime,
      "Content-Length": String(bytes.length),
      "Cache-Control": "private, no-store",
      ETag: `"${validator}"`,
    },
  });
const resolution = (changes: Record<string, unknown> = {}) => ({
  version: 1,
  selection: { kind: "original-image", item_id: 42, variant, revision },
  validator,
  read: {
    url: "https://edge.test/v1/read",
    authorization: "capability",
    capability: "test-capability",
    expires_at: Math.floor(Date.now() / 1000) + 120,
  },
  server: {
    url: `/api/content/delivery/read/original-image/42/${variant}?${new URLSearchParams({ revision, validator })}`,
    authorization: "session",
    capability: null,
    expires_at: null,
  },
  ...changes,
});
const json = (
  value: unknown,
  status = 200,
  type = "application/vnd.noquitlingo.delivery+json",
) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": type, "Cache-Control": "private, no-store" },
  });
let storage: MediaStorage;
let generation: number;
let foreground: DocumentVisibilityState;
let sequence: number;
let blobs: Map<string, Blob>;
let revoked: string[];
let imageProbes: string[];
const request = vi.fn<typeof authService.authFetch>();
const edge = vi.fn<typeof fetch>();

beforeEach(() => {
  generation = 0;
  foreground = "visible";
  sequence = 0;
  blobs = new Map();
  revoked = [];
  imageProbes = [];
  fixture.intersections.clear();
  storage = {
    read: vi.fn(async () => ({ generation: 0, entry: null, file: null })),
    commit: vi.fn(async () => "stored" as const),
    revalidate: vi.fn(async () => "stored" as const),
    invalidate: vi.fn(async () => {}),
    repair: vi.fn(async () => {}),
    usage: vi.fn(async () => ({ entries: 0, bytes: 0 })),
  };
  fixture.media = new MediaReadCache(storage);
  fixture.media.setScope("account-a");
  fixture.cache = new ClientReadCache(createMemoryCacheStorage());
  fixture.cache.setScope("account-a");
  request.mockReset().mockImplementation(async () => imageResponse());
  edge.mockReset().mockRejectedValue(new Error("Unexpected non-session read"));
  vi.spyOn(authService, "authFetch").mockImplementation(request);
  vi.spyOn(authService, "captureRuntimeGuard").mockImplementation(() => {
    const captured = generation;
    return () => captured === generation;
  });
  vi.spyOn(authService, "getSessionScope").mockReturnValue("account-a");
  vi.spyOn(document, "visibilityState", "get").mockImplementation(
    () => foreground,
  );
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("fetch", edge);
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    const uri = `blob:original-${++sequence}`;
    blobs.set(uri, blob as Blob);
    return uri;
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((uri) =>
    revoked.push(uri),
  );
  vi.stubGlobal(
    "Image",
    class {
      set src(uri: string) {
        if (uri) imageProbes.push(uri);
      }
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      private targets: Element[] = [];
      constructor(private callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        this.targets.push(target);
        fixture.intersections.set(target, () =>
          this.callback(
            [{ isIntersecting: true, target } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          ),
        );
      }
      disconnect() {
        this.targets.forEach((target) => fixture.intersections.delete(target));
      }
      unobserve(target: Element) {
        fixture.intersections.delete(target);
      }
    },
  );
});
afterEach(() => {
  cleanup();
  fixture.media.dispose();
  fixture.cache.dispose();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function intersect(image: Element) {
  await act(async () => fixture.intersections.get(image)?.());
}
async function localImage(alt = "Original") {
  await intersect(screen.getByAltText(alt));
  return waitFor(() => {
    // The display owner can replace the node when its admitted URI changes.
    const image = screen.getByAltText(alt) as HTMLImageElement;
    expect(image.getAttribute("src")).toMatch(/^blob:/);
    return image;
  });
}
function load(image: HTMLImageElement, width = 1200, height = 1800) {
  Object.defineProperties(image, {
    naturalWidth: { configurable: true, value: width },
    naturalHeight: { configurable: true, value: height },
  });
  fireEvent.load(image);
}
function Owner({ src = original, onLoad = vi.fn(), onError = vi.fn() }) {
  return (
    <OriginalReaderImage
      src={src}
      alt="Original"
      loading="eager"
      onLoad={onLoad}
      onError={onError}
    >
      {({ image, unavailable, retry, open }) => (
        <div>
          {image}
          {unavailable && <button onClick={retry}>Retry owned image</button>}
          <button onClick={open}>Enlarge owned image</button>
        </div>
      )}
    </OriginalReaderImage>
  );
}

it.each([
  ["image/png", png],
  ["image/jpeg", jpeg],
] as const)(
  "acquires advertised %s direct bytes as one no-store Blob GET",
  async (mime, bytes) => {
    request.mockImplementation(async () => imageResponse(mime, bytes));
    const view = render(
      <CachedImage
        src={`${original}&token=stale&local_profile_id=old`}
        alt="Original"
        loading="eager"
      />,
    );
    const image = await localImage();
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0][0]).toBe(original);
    const init = request.mock.calls[0][1]!;
    expect(new Headers(init.headers).get("X-NoQuitLingo-Accept-Delivery")).toBe(
      "v3",
    );
    expect(init.redirect).toBe("error");
    expect(blobs.get(image.src)).toMatchObject({
      type: mime,
      size: bytes.length,
    });
    expect(storage.commit).not.toHaveBeenCalled();
    expect(edge).not.toHaveBeenCalled();
    view.unmount();
    expect(revoked).toEqual([image.src]);
  },
);

it.each([
  `${original}&retry=1`,
  original.replace(backend, "https://foreign.test"),
  original.replace("/image/", "/%69mage/"),
  original.replace("?revision=", "?revision=wrong&revision="),
])(
  "fails closed for malformed or foreign original candidate %s",
  async (src) => {
    const unavailable = vi.fn();
    render(
      <CachedImage
        src={src}
        alt="Original"
        loading="eager"
        onUnavailable={unavailable}
      />,
    );
    await waitFor(() => expect(unavailable).toHaveBeenCalled());
    expect(screen.getByAltText("Original")).not.toHaveAttribute("src");
    expect(request).not.toHaveBeenCalled();
    expect(edge).not.toHaveBeenCalled();
  },
);

it("uses the real negotiation owner for one bound renewal and authenticated fallback", async () => {
  request
    .mockResolvedValueOnce(json(resolution()))
    .mockResolvedValueOnce(json(resolution()))
    .mockResolvedValueOnce(imageResponse());
  edge
    .mockResolvedValueOnce(
      json(
        {
          version: 1,
          error: {
            code: "capability_expired",
            category: "renewal",
            recovery: "renew",
          },
        },
        401,
        "application/json",
      ),
    )
    .mockResolvedValueOnce(
      json(
        {
          version: 1,
          error: {
            code: "capacity_exceeded",
            category: "capacity",
            recovery: "fallback",
          },
        },
        503,
        "application/json",
      ),
    );
  render(<Owner />);
  await localImage();
  expect(request).toHaveBeenCalledTimes(3);
  expect(edge).toHaveBeenCalledTimes(2);
  for (const [url, init] of edge.mock.calls) {
    expect(url).toBe("https://edge.test/v1/read");
    expect(init).toMatchObject({
      credentials: "omit",
      redirect: "manual",
      referrerPolicy: "no-referrer",
    });
    const headers = new Headers(init?.headers);
    expect(headers.get("X-NoQuitLingo-Delivery-Capability")).toBe(
      "test-capability",
    );
    for (const name of [
      "Authorization",
      "Cookie",
      "X-NoQuitLingo-Local-Profile-Id",
      "X-NoQuitLingo-Accept-Delivery",
    ])
      expect(headers.has(name)).toBe(false);
  }
  expect(request.mock.calls[1][0]).toContain(`validator=${validator}`);
  expect(request.mock.calls[2][0]).toBe(resolution().server.url);
  expect(imageProbes).toEqual([]);
});

it("retains an actionable terminal state without parent probes or focus retry, and retries the model", async () => {
  request
    .mockResolvedValueOnce(
      json(
        resolution({
          selection: { kind: "original-image", item_id: 43, variant, revision },
        }),
      ),
    )
    .mockImplementation(async () => imageResponse());
  const onError = vi.fn();
  render(<Owner onError={onError} />);
  await screen.findByRole("button", { name: "Retry owned image" });
  expect(screen.getByAltText("Original")).not.toHaveAttribute("src");
  await act(async () => {
    foreground = "hidden";
    fireEvent(document, new Event("visibilitychange"));
  });
  await act(async () => {
    foreground = "visible";
    fireEvent(document, new Event("visibilitychange"));
    fireEvent(window, new Event("online"));
  });
  expect(request).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Retry owned image" }));
  await localImage();
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1][0]).toBe(original);
  expect(onError).not.toHaveBeenCalled();
  expect(edge).not.toHaveBeenCalled();
});

it("keeps dimensions and enlargement on the held Blob without a second server read", async () => {
  const onLoad = vi.fn((event: SyntheticEvent<HTMLImageElement>) => ({
    uri: event.currentTarget.src,
    width: event.currentTarget.naturalWidth,
    height: event.currentTarget.naturalHeight,
  }));
  const view = render(<Owner onLoad={onLoad} />);
  const image = await localImage();
  load(image, 321, 654);
  expect(onLoad.mock.results[0].value).toEqual({
    uri: image.src,
    width: 321,
    height: 654,
  });
  fireEvent.click(screen.getByRole("button", { name: "Enlarge owned image" }));
  expect(within(screen.getByRole("dialog")).getByRole("img")).toHaveAttribute(
    "src",
    image.src,
  );
  expect(request).toHaveBeenCalledOnce();
  expect(imageProbes).toEqual([]);
  expect(revoked).toEqual([]);
  view.unmount();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(revoked).toEqual([image.src]);
});

it.each(["account", "foreground", "pagehide"] as const)(
  "retires a displayed original and its preview on %s",
  async (kind) => {
    render(<Owner />);
    const image = await localImage();
    load(image);
    const uri = image.src;
    fireEvent.click(
      screen.getByRole("button", { name: "Enlarge owned image" }),
    );
    await act(async () => {
      if (kind === "account") {
        generation++;
        fixture.media.setScope(null);
      } else if (kind === "foreground") {
        foreground = "hidden";
        fireEvent(document, new Event("visibilitychange"));
      } else fireEvent(window, new Event("pagehide"));
    });
    expect(screen.getByAltText("Original")).not.toHaveAttribute("src");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(revoked).toContain(uri);
    if (kind === "foreground") {
      await act(async () => {
        foreground = "visible";
        fireEvent(document, new Event("visibilitychange"));
      });
      await localImage();
      expect(request).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole("dialog")).toBeNull();
    }
  },
);

it("fences late headers/body across A-to-B-to-A and unmount", async () => {
  let finish!: () => void;
  request
    .mockImplementationOnce(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(png);
              finish = () => {
                try {
                  controller.close();
                } catch {
                  /* already cancelled */
                }
              };
            },
          }),
          { headers: imageResponse().headers },
        ),
    )
    .mockImplementation(async () => imageResponse());
  const view = render(<Owner />);
  await waitFor(() => expect(request).toHaveBeenCalledOnce());
  await act(async () => {
    generation += 2;
    fixture.media.setScope("account-b");
    fixture.media.setScope("account-a");
    finish();
  });
  await localImage();
  expect(request).toHaveBeenCalledTimes(2);
  expect(blobs.size).toBe(1);
  view.unmount();
  expect(revoked).toHaveLength(1);
});

it("allows one decode repair, then offers explicit retry without a native escape", async () => {
  const onError = vi.fn();
  render(<Owner onError={onError} />);
  fireEvent.error(await localImage());
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  const repaired = await localImage();
  fireEvent.error(repaired);
  await screen.findByRole("button", { name: "Retry owned image" });
  expect(onError).not.toHaveBeenCalled();
  expect(screen.getByAltText("Original")).not.toHaveAttribute("src");
  fireEvent.click(screen.getByRole("button", { name: "Retry owned image" }));
  await localImage();
  expect(request).toHaveBeenCalledTimes(3);
  expect(request.mock.calls.every(([url]) => url === original)).toBe(true);
});

it("coalesces visible originals while keeping each mounted Blob lease independent", async () => {
  let finish!: () => void;
  request.mockImplementation(
    () =>
      new Promise<Response>((resolve) => {
        finish = () => resolve(imageResponse());
      }),
  );
  // Observe the real coordinator, not a mocked read/session. Each read joins
  // synchronously before returning its promise, after its own WebCrypto hash.
  const reads = vi.spyOn(fixture.media, "read");
  const view = render(
    <>
      <CachedImage key="first" src={original} alt="First" loading="eager" />
      <CachedImage key="second" src={original} alt="Second" loading="eager" />
    </>,
  );
  await waitFor(() => {
    expect(reads).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledOnce();
  });
  expect(reads.mock.results.map((result) => result.type)).toEqual([
    "return",
    "return",
  ]);
  expect(reads.mock.calls[0][0].key).toBe(reads.mock.calls[1][0].key);
  expect(
    reads.mock.calls.every(([, options]) => options?.signal?.aborted === false),
  ).toBe(true);
  expect(storage.read).toHaveBeenCalledOnce();
  expect(blobs.size).toBe(0);
  expect(screen.getByAltText("First")).not.toHaveAttribute("src");
  expect(screen.getByAltText("Second")).not.toHaveAttribute("src");
  await act(async () => finish());
  const first = await localImage("First");
  const second = await localImage("Second");
  load(first);
  load(second);
  expect(first.src).toBe(second.src);
  expect(blobs.size).toBe(1);
  expect(request).toHaveBeenCalledOnce();
  view.rerender(
    <>
      <CachedImage key="first" src={original} alt="First" loading="eager" />
    </>,
  );
  expect(screen.getByAltText("First")).toBe(first);
  expect(first).toBeVisible();
  expect(request).toHaveBeenCalledOnce();
  expect(revoked).toEqual([]);
  view.unmount();
  expect(revoked).toEqual([first.src]);
});

it("does not relax the WebP-only cover profile when originals accept PNG", async () => {
  const unavailable = vi.fn();
  render(
    <CachedImage
      src={`${backend}/api/content/delivery/cover/42/cover-thumb?v=1`}
      alt="Cover"
      loading="eager"
      onUnavailable={unavailable}
    />,
  );
  await waitFor(() => expect(unavailable).toHaveBeenCalled());
  expect(screen.getByAltText("Cover")).not.toHaveAttribute("src");
  expect(request).toHaveBeenCalledOnce();
  expect(blobs.size).toBe(0);
});

it("retires a pending original body on unmount without allocating a late Blob", async () => {
  let finish!: () => void;
  let cancelled = false;
  request.mockImplementation(
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(png);
            finish = () => {
              if (!cancelled) controller.close();
            };
          },
          cancel() {
            cancelled = true;
          },
        }),
        { headers: imageResponse().headers },
      ),
  );
  const view = render(<Owner />);
  await waitFor(() => expect(request).toHaveBeenCalledOnce());
  view.unmount();
  await act(async () => finish());
  expect(blobs.size).toBe(0);
  expect(cancelled).toBe(true);
});

it("never falls back when bounded Blob allocation fails", async () => {
  vi.mocked(URL.createObjectURL).mockImplementation(() => {
    throw new Error("allocation failed");
  });
  render(<Owner />);
  await screen.findByRole("button", { name: "Retry owned image" });
  expect(screen.getByAltText("Original")).not.toHaveAttribute("src");
  expect(request).toHaveBeenCalledOnce();
  expect(edge).not.toHaveBeenCalled();
});

const block = {
  type: "image" as const,
  image_path: path,
  alt: "Original",
  image_width: 1200,
  image_height: 1800,
  page_index: 0,
};
const hints = { [path]: delivery() };
const readerProps = {
  article: {
    id: sourceId,
    title: "Illustrated",
    source_type: "epub" as const,
    blocks: [block],
    sentence_count: 0,
    metadata: {
      artifact_key: revision,
      image_delivery_urls: hints,
      content_profile: "image_pages",
      progress_unit: "page",
    },
  },
  visibleCount: 20,
  setVisibleCount: vi.fn(),
  showWordlistHighlights: false,
  setShowWordlistHighlights: vi.fn(),
  wordbookSize: 0,
  selectedWord: null,
  onWordClick: vi.fn(),
  markerModeEnabled: false,
  setMarkerModeEnabled: vi.fn(),
  onBackToLibrary: vi.fn(),
  onBookComplete: vi.fn(),
  onImageClick: vi.fn(),
};

it.each([
  "virtual",
  "nonvirtual",
  "page",
  "reader-page",
  "reader-virtual",
] as const)(
  "selects EPUB metadata originals in %s and keeps preview leased",
  async (kind) => {
    const onImageClick = vi.fn();
    const bundle = readerProps.article;
    render(
      kind === "virtual" ? (
        <ReadingVirtualizedRenderer
          articleId={sourceId}
          title="Illustrated"
          documentRevision={revision}
          imageDeliveryUrls={hints}
          blocks={[block]}
          onWordClick={vi.fn()}
          onImageClick={onImageClick}
        />
      ) : kind === "nonvirtual" ? (
        <>{new TextContentRenderer().render({ bundle, onImageClick })}</>
      ) : kind === "page" ? (
        <PageReadingRenderer
          articleId={sourceId}
          title="Illustrated"
          documentRevision={revision}
          imageDeliveryUrls={hints}
          blocks={[block]}
          onImageClick={onImageClick}
        />
      ) : (
        <MemoryRouter>
          <ReaderView
            {...readerProps}
            onImageClick={onImageClick}
            article={
              kind === "reader-page"
                ? bundle
                : {
                    ...bundle,
                    metadata: {
                      ...bundle.metadata,
                      content_profile: "prose",
                      progress_unit: "sentence",
                    },
                  }
            }
          />
        </MemoryRouter>
      ),
    );
    const image = await localImage();
    load(image);
    fireEvent.click(image);
    expect(within(screen.getByRole("dialog")).getByRole("img")).toHaveAttribute(
      "src",
      image.src,
    );
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0][0]).toBe(original);
    expect(onImageClick).not.toHaveBeenCalled(); // Parent never retains an unleased Blob or JSON URL.
    expect(imageProbes).toEqual([]);
  },
);

it("keeps unadvertised large assets on the legacy native path and rejects bad hints", () => {
  const onImageClick = vi.fn();
  const src = buildContentImageUrl(sourceId, path, {
    kind: "epub",
    documentRevision: revision,
    imageDeliveryUrls: { [path]: `${delivery()}&retry=1` },
  });
  render(
    <ImageBlock src={src} alt="Large original" onImageClick={onImageClick} />,
  );
  const image = screen.getByAltText("Large original");
  expect(image).toHaveAttribute("src", src);
  expect(src).toContain("/api/content/asset?");
  expect(src).toContain(`document_revision=${revision}`);
  fireEvent.click(image);
  expect(onImageClick).toHaveBeenCalledWith(src, "Large original", undefined);
  expect(request).not.toHaveBeenCalled();
  expect(storage.read).not.toHaveBeenCalled();
});

it("does not hand negotiated neighbor URLs to new Image or eagerly fetch a chapter", async () => {
  const blocks = Array.from({ length: 20 }, (_, index) => ({
    ...block,
    image_path: `Images/${index}.png`,
    alt: `Image ${index}`,
    page_index: index,
  }));
  const allHints = Object.fromEntries(
    blocks.map((entry) => [
      entry.image_path,
      delivery(`images/${entry.page_index.toString(16).padStart(64, "0")}`),
    ]),
  );
  render(
    <PageReadingRenderer
      articleId={sourceId}
      title="Pages"
      documentRevision={revision}
      imageDeliveryUrls={allHints}
      blocks={blocks}
      onImageClick={vi.fn()}
    />,
  );
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2)); // Existing first-two eager policy only.
  expect(imageProbes).toEqual([]);
  expect(screen.getByAltText("Image 19")).not.toHaveAttribute("src");
  await localImage("Image 19");
  expect(request).toHaveBeenCalledTimes(3);
  expect(
    Array.from(document.querySelectorAll("img[src]")).every((img) =>
      img.getAttribute("src")!.startsWith("blob:"),
    ),
  ).toBe(true);
});

it("reaches a later virtual image without warming the whole chapter", async () => {
  const blocks = Array.from({ length: 8 }, (_, index) => ({
    ...block,
    image_path: `Images/${index}.png`,
    alt: `Virtual ${index}`,
  }));
  const allHints = Object.fromEntries(
    blocks.map((entry, index) => [
      entry.image_path,
      delivery(`images/${index.toString(16).padStart(64, "0")}`),
    ]),
  );
  render(
    <ReadingVirtualizedRenderer
      articleId={sourceId}
      title="Long chapter"
      documentRevision={revision}
      imageDeliveryUrls={allHints}
      blocks={blocks}
      onWordClick={vi.fn()}
      onImageClick={vi.fn()}
    />,
  );
  expect(screen.queryByAltText("Virtual 7")).toBeNull();
  expect(request).not.toHaveBeenCalled();
  await localImage("Virtual 0");
  expect(request).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Next virtual window" }));
  await localImage("Virtual 2");
  expect(request).toHaveBeenCalledTimes(2);
  expect(revoked).toHaveLength(1);
});

const comicProps = {
  title: "Comic",
  sourceId: "comic:logical-book:0",
  currentPage: 0,
  fitMode: "page" as const,
  loading: false,
  imageError: false,
  onBack: vi.fn(),
  onBackToLibrary: vi.fn(),
  onChangeReaderMode: vi.fn(),
  onChangeFitMode: vi.fn(),
  onGoToPage: vi.fn(),
  onSeekRatio: vi.fn(),
  onRetryImage: vi.fn(),
  onImageError: vi.fn(),
};
it.each(["paged", "scroll"] as const)(
  "retries a denied Comic %s image through its owner, not the parent",
  async (readerMode) => {
    request
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockImplementation(async () => imageResponse());
    const onImageError = vi.fn();
    const onRetryImage = vi.fn();
    render(
      <ComicReaderShell
        {...comicProps}
        pages={[{ index: 0, assetPath: "pages/0", alt: "Comic 0" }]}
        readerMode={readerMode}
        scrollLoadedPageIndexes={new Set([0])}
        getPageImageUrl={() =>
          `${backend}${delivery("pages/0", comicRevision)}`
        }
        onImageError={onImageError}
        onRetryImage={onRetryImage}
      />,
    );
    await intersect(screen.getByAltText("Comic 0"));
    const retry = await screen.findByRole("button", { name: "Retry page" });
    expect(request).toHaveBeenCalledOnce();
    fireEvent.click(retry);
    await localImage("Comic 0");
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0][0]).toBe(request.mock.calls[1][0]);
    expect(onImageError).not.toHaveBeenCalled();
    expect(onRetryImage).not.toHaveBeenCalled();
  },
);

it.each(["paged", "scroll"] as const)(
  "uses owned Comic %s images, preserves measurement, and excludes negotiated preloads",
  async (readerMode) => {
    const pages = Array.from({ length: 30 }, (_, index) => ({
      index,
      assetPath: `pages/${index}`,
      alt: `Comic ${index}`,
    }));
    const urls = Object.fromEntries(
      pages.map((page) => [
        page.assetPath,
        delivery(page.assetPath, comicRevision),
      ]),
    );
    const resolver = (page: ComicPage) =>
      buildContentImageUrl(comicProps.sourceId, page.assetPath, {
        kind: "comic",
        documentRevision: comicRevision,
        imageDeliveryUrls: urls,
      });
    const onScrollImageLoad = vi.fn();
    render(
      <ComicReaderShell
        {...comicProps}
        pages={pages}
        readerMode={readerMode}
        scrollLoadedPageIndexes={new Set([0])}
        getPageImageUrl={resolver}
        onScrollImageLoad={onScrollImageLoad}
      />,
    );
    const image = await localImage("Comic 0");
    load(image, 600, 1800);
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0][0]).toBe(
      `${backend}${delivery("pages/0", comicRevision)}`,
    );
    expect(document.querySelectorAll("img")).toHaveLength(1);
    if (readerMode === "scroll") {
      await waitFor(() => expect(onScrollImageLoad).toHaveBeenCalledOnce());
      expect(image.parentElement).toHaveStyle({ aspectRatio: "600 / 1800" });
    }
    expect(imageProbes).toEqual([]);
  },
);
