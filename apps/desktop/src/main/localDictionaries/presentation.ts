import { randomBytes, randomUUID, createHash } from "node:crypto";
import {
  validateLocalDictionaryRequest,
  type LocalDictionaryResponse,
} from "@noquitlingo/shared/local-dictionaries";
import {
  createDictionaryPage,
  dictionaryPresentationCsp,
  dictionaryThemeCss,
  dictionaryMediaInfo,
  decodeDictionaryInlineAsset,
  presentationAssetBase,
  PRESENTATION_MEDIA_LIMITS as M,
  type DictionaryPresentationSession,
  type PreparedDictionaryDocument,
  type DictionaryPresentationRequest,
} from "@noquitlingo/shared/local-dictionaries/presentation";
import { DesktopDictionaryCatalog } from "./catalog";
import { DictionaryHostError } from "./helper";

type Lease = DictionaryPresentationSession & {
  installationId: string;
  revision: string;
  documentId: string;
  prepared?: PreparedDictionaryDocument;
  page?: string;
  bytes: number;
  pixels: number;
  fonts: number;
  admitted: Set<string>;
};
function fail(code: string): never {
  throw new DictionaryHostError(code);
}
const blocked = () =>
  new Response("unavailable", {
    status: 403,
    headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" },
  });
export class DesktopDictionaryPresentation {
  private active?: Lease;
  private epoch = 0;
  private pending = new Map<string, AbortController>();
  private bridgeHash: string;
  constructor(
    private catalog: DesktopDictionaryCatalog,
    private bridge: string,
  ) {
    // Inline script CSP hashes cover HTML-parsed bytes. HTML preprocessing
    // normalizes CRLF/lone CR, including Windows checkout line endings.
    this.bridge = bridge.replace(/\r\n?/g, "\n");
    this.bridgeHash = createHash("sha256").update(this.bridge).digest("base64");
    catalog.subscribe(() => {
      const a = this.active;
      if (
        a &&
        !catalog
          .snapshot()
          .sources.some(
            (s) =>
              s.installationId === a.installationId &&
              s.revision === a.revision &&
              s.enabled &&
              s.status === "ready",
          )
      )
        this.retire();
    });
  }
  retire() {
    this.epoch++;
    this.active = undefined;
    for (const work of this.pending.values()) work.abort();
  }
  cancel(id: string) {
    this.pending.get(id)?.abort();
  }
  private lease(id: string, capability: string): Lease {
    const a = this.active;
    if (!a || a.presentationId !== id || a.capability !== capability)
      fail("source-changed");
    if (
      !this.catalog
        .snapshot()
        .sources.some(
          (s) =>
            s.installationId === a.installationId &&
            s.revision === a.revision &&
            s.enabled &&
            s.status === "ready",
        )
    ) {
      this.retire();
      fail("source-changed");
    }
    return a;
  }
  private current(a: Lease) {
    if (this.active !== a) fail("source-changed");
    return this.lease(a.presentationId, a.capability);
  }
  private async work<T>(
    id: string,
    action: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (this.pending.has(id)) fail("invalid-request");
    if (this.pending.size >= 8) fail("limit-exceeded");
    const controller = new AbortController();
    this.pending.set(id, controller);
    const deadline = setTimeout(() => controller.abort(), 300_000);
    try {
      const result = await action(controller.signal);
      if (controller.signal.aborted) fail("cancelled");
      return result;
    } finally {
      clearTimeout(deadline);
      this.pending.delete(id);
    }
  }
  async request(raw: unknown): Promise<LocalDictionaryResponse> {
    try {
      const r = (() => {
        try {
          const request = validateLocalDictionaryRequest(raw);
          if (!request.operation.startsWith("presentation-"))
            fail("invalid-request");
          return request as DictionaryPresentationRequest;
        } catch {
          return fail("invalid-request");
        }
      })();
      if (!this.catalog.snapshot().supported || !this.bridge)
        fail("unsupported");
      if (r.operation === "presentation-begin") {
        this.retire();
        const epoch = this.epoch;
        await this.work(r.requestId, () =>
          this.catalog.authorizePresentation(
            r.installationId,
            r.revision,
            r.documentId,
          ),
        );
        if (epoch !== this.epoch) fail("cancelled");
        const presentationId = randomUUID();
        const capability = randomBytes(32).toString("base64url");
        const session = {
          presentationId,
          capability,
          assetBase: presentationAssetBase(
            "desktop",
            presentationId,
            capability,
          ),
        };
        this.active = {
          ...session,
          installationId: r.installationId,
          revision: r.revision,
          documentId: r.documentId,
          bytes: 0,
          pixels: 0,
          fonts: 0,
          admitted: new Set(),
        };
        return { status: "ok", data: session };
      }
      const a = this.lease(r.presentationId, r.capability);
      if (r.operation === "presentation-close") {
        this.retire();
        return { status: "ok", data: null };
      }
      const preserveColors =
        this.catalog
          .snapshot()
          .sources.find((s) => s.installationId === a.installationId)
          ?.themeMode === "dictionary";
      if (r.operation === "presentation-theme")
        return {
          status: "ok",
          data: {
            css: dictionaryThemeCss(r.theme, preserveColors),
            preserveColors,
          },
        };
      if (r.operation === "presentation-stylesheet") {
        const text = await this.work(r.requestId, async (signal) => {
          try {
            const bytes = await this.catalog.resource(
              a.installationId,
              a.revision,
              r.path,
              signal,
            );
            this.current(a);
            if (bytes.length > 256 * 1024) fail("limit-exceeded");
            const encoding =
              bytes[0] === 255 && bytes[1] === 254
                ? "utf-16le"
                : bytes[0] === 254 && bytes[1] === 255
                  ? "utf-16be"
                  : "utf-8";
            return new TextDecoder(encoding, { fatal: true }).decode(bytes);
          } catch (error) {
            if (
              error instanceof DictionaryHostError &&
              error.code === "resource-missing"
            )
              return undefined;
            throw error;
          }
        });
        this.current(a);
        return {
          status: "ok",
          data: text === undefined ? {} : { stylesheet: text },
        };
      }
      if (r.operation === "presentation-publish") {
        await this.work(r.requestId, async (signal) => {
          await this.catalog.authorizePresentation(
            a.installationId,
            a.revision,
            a.documentId,
          );
          this.current(a);
          if (signal.aborted) fail("cancelled");
          if (a.prepared) fail("invalid-request");
          a.page = createDictionaryPage({
            session: a,
            prepared: r.prepared,
            theme: r.theme,
            preserveColors,
            bridge: this.bridge,
            bridgeHash: this.bridgeHash,
          });
          a.prepared = r.prepared;
        });
        return {
          status: "ok",
          data: { url: a.assetBase.slice(0, -6) + "document" },
        };
      }
      if (r.operation === "presentation-action") {
        const link =
          a.prepared?.links.find((l) => l.id === r.linkId) ??
          fail("invalid-request");
        return {
          status: "ok",
          data: {
            link,
            ...(link.kind === "audio"
              ? { audioUrl: a.assetBase + link.assetId }
              : {}),
          },
        };
      }
      fail("invalid-request");
    } catch (error) {
      return {
        status: "error",
        code: (error instanceof DictionaryHostError
          ? error.code
          : "read-failed") as any,
      };
    }
  }
  /** Only current opaque IDs can reach the reader. Never turn a URI path into a
   * filesystem path, use general app asset endpoints, or fall back to fetch. */
  async respond(request: Request): Promise<Response> {
    try {
      if (request.method !== "GET") return blocked();
      const url = new URL(request.url);
      if (
        url.protocol !== "noquitlingo-dictionary:" ||
        url.hostname !== "assets" ||
        url.username ||
        url.password ||
        url.search ||
        url.port
      )
        return blocked();
      const parts = url.pathname.split("/");
      if (parts[0] !== "" || parts[1] !== "dictionary" || parts.length < 5)
        return blocked();
      const a = this.lease(parts[2], parts[3]);
      const headers = {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Access-Control-Allow-Origin": "*",
        "Cross-Origin-Resource-Policy": "cross-origin",
        "Content-Security-Policy": "default-src 'none'",
        "Referrer-Policy": "no-referrer",
      };
      if (parts.length === 5 && parts[4] === "document" && a.page) {
        await this.work(randomUUID(), (signal) =>
          this.catalog.verifyPresentationSource(
            a.installationId,
            a.revision,
            signal,
          ),
        );
        this.current(a);
        return new Response(a.page, {
          headers: {
            ...headers,
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy": dictionaryPresentationCsp(
              a.assetBase,
              this.bridgeHash,
            ),
          },
        });
      }
      if (
        parts.length !== 6 ||
        parts[4] !== "asset" ||
        !/^a\d{1,3}$/.test(parts[5])
      )
        return blocked();
      const asset =
        a.prepared?.assets.find((asset) => asset.id === parts[5]) ??
        fail("resource-missing");
      const bytes = await this.work(randomUUID(), async (signal) => {
        if (asset.data !== undefined) {
          await this.catalog.verifyPresentationSource(
            a.installationId,
            a.revision,
            signal,
          );
          return (
            decodeDictionaryInlineAsset(asset.data) ?? fail("invalid-request")
          );
        }
        return this.catalog.resource(
          a.installationId,
          a.revision,
          asset.path,
          signal,
        );
      });
      this.current(a);
      const media =
        dictionaryMediaInfo(asset.path, bytes) ?? fail("unsupported");
      if (!a.admitted.has(asset.id)) {
        if (
          a.bytes + bytes.length > M.bytes ||
          a.pixels + (media.pixels ?? 0) > M.pixels ||
          a.fonts + (media.fontBytes ?? 0) > M.fontDecodedBytes
        )
          fail("limit-exceeded");
        a.bytes += bytes.length;
        a.pixels += media.pixels ?? 0;
        a.fonts += media.fontBytes ?? 0;
        a.admitted.add(asset.id);
      }
      const range = request.headers.get("range");
      if (range) {
        const match = /^bytes=(\d+)-(\d*)$/.exec(range);
        if (!match) return blocked();
        const start = Number(match[1]);
        const end = match[2] ? Number(match[2]) : bytes.length - 1;
        if (
          !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(end) ||
          start < 0 ||
          start > end ||
          end >= bytes.length
        )
          return new Response(null, { status: 416, headers });
        return new Response(Uint8Array.from(bytes.subarray(start, end + 1)), {
          status: 206,
          headers: {
            ...headers,
            "Content-Type": media.mime,
            "Content-Range": `bytes ${start}-${end}/${bytes.length}`,
            "Accept-Ranges": "bytes",
          },
        });
      }
      return new Response(Uint8Array.from(bytes), {
        headers: {
          ...headers,
          "Content-Type": media.mime,
          "Accept-Ranges": "bytes",
        },
      });
    } catch {
      return blocked();
    }
  }
}
