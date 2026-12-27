import { randomUUID } from "node:crypto";
import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { IPC_CHANNELS } from "../shared/ipc";
import type { DesktopNetworkSettings } from "./outboundNetworkPolicy";
import {
  AudiobookPublisherError,
  fetchPodcastPublisher,
} from "./audiobookPublisherTransport";

export const PODCAST_MEDIA_SCHEME = "noquitlingo-podcast";

type Source = {
  owner: number;
  url: string;
  pinned?: { url: string; total: string | null; etag: string | null };
  opening?: Promise<void>;
  onPolicyFailure?: () => void;
  active: Set<AbortController>;
};

/** Only opaque, renderer-owned capabilities can reach this handler. Publisher
 * credentials/cookies and arbitrary request headers never cross the boundary. */
export class PodcastMediaTransport {
  private readonly sources = new Map<string, Source>();

  constructor(
    private readonly network: () => DesktopNetworkSettings | undefined,
    private readonly fetch = fetchPodcastPublisher,
  ) {}

  create(
    owner: number,
    url: unknown,
    onPolicyFailure?: () => void,
  ): string | null {
    if (typeof url !== "string" || url.length > 8192 || this.sources.size >= 32)
      return null;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" || parsed.username || parsed.password)
        return null;
    } catch {
      return null;
    }
    const key = randomUUID();
    this.sources.set(key, { owner, url, onPolicyFailure, active: new Set() });
    return `${PODCAST_MEDIA_SCHEME}://audio/${key}`;
  }

  release(owner: number, url?: string): void {
    for (const [key, source] of this.sources) {
      if (
        source.owner !== owner ||
        (url && url !== `${PODCAST_MEDIA_SCHEME}://audio/${key}`)
      )
        continue;
      this.sources.delete(key);
      for (const controller of source.active) controller.abort();
    }
  }

  async respond(request: Request): Promise<Response> {
    const headers = {
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
    };
    const deny = (status: number) => new Response(null, { status, headers });
    const url = new URL(request.url);
    const key = url.pathname.slice(1);
    const source = this.sources.get(key);
    if (url.hostname !== "audio" || url.search || !source) return deny(404);
    if (!["GET", "HEAD"].includes(request.method)) return deny(405);
    const range = request.headers.get("range");
    if (
      range &&
      (!/^bytes=(?:\d+-\d*|-\d+)$/.test(range) || range.length > 100)
    )
      return deny(416);
    if (source.active.size >= 4) return deny(429);
    const controller = new AbortController();
    source.active.add(controller);
    const abort = () => controller.abort();
    request.signal.addEventListener("abort", abort, { once: true });
    if (request.signal.aborted) controller.abort();
    const cleanup = () => {
      source.active.delete(controller);
      request.signal.removeEventListener("abort", abort);
    };
    let finishOpening: (() => void) | undefined;
    let upstream: Response | undefined;
    try {
      // The first actual playback request selects the asset. Concurrent range
      // requests wait for its metadata instead of independently resolving ads.
      if (source.opening) await source.opening;
      controller.signal.throwIfAborted();
      if (this.sources.get(key) !== source) throw new Error("retired");
      if (!source.pinned)
        source.opening = new Promise<void>((resolve) => {
          finishOpening = resolve;
        });
      const selected = await this.fetch(
        source.pinned?.url ?? source.url,
        controller.signal,
        this.network(),
        range,
      );
      upstream = selected.response;
      const contentRange = upstream.headers.get("content-range");
      const total =
        contentRange?.match(/\/(\d+)$/)?.[1] ??
        (upstream.status === 200
          ? upstream.headers.get("content-length")
          : null);
      const etag = upstream.headers.get("etag");
      if (upstream.status !== 416) {
        if (
          total !== null &&
          (!/^\d+$/.test(total) ||
            !Number.isSafeInteger(Number(total)) ||
            Number(total) <= 0)
        )
          throw new Error("unknown_asset");
        if (
          source.pinned &&
          (selected.resolvedUrl !== source.pinned.url ||
            (total !== null &&
              source.pinned.total !== null &&
              total !== source.pinned.total) ||
            etag !== source.pinned.etag)
        )
          throw new Error("changed_asset");
        source.pinned ??= { url: selected.resolvedUrl, total, etag };
        source.pinned.total ??= total;
      }
      const responseHeaders = new Headers(headers);
      for (const name of [
        "content-type",
        "content-length",
        "content-range",
        "accept-ranges",
        "etag",
      ]) {
        const value = upstream.headers.get(name);
        if (value) responseHeaders.set(name, value);
      }
      finishOpening?.();
      finishOpening = undefined;
      if (
        request.method === "HEAD" ||
        upstream.status === 416 ||
        !upstream.body
      ) {
        await upstream.body?.cancel();
        cleanup();
        return new Response(null, {
          status: upstream.status,
          headers: responseHeaders,
        });
      }
      const reader = upstream.body.getReader();
      const body = new ReadableStream<Uint8Array>({
        async pull(stream) {
          try {
            const result = await reader.read();
            if (result.done) {
              cleanup();
              stream.close();
            } else stream.enqueue(result.value);
          } catch {
            cleanup();
            // Cancellation may already have closed the downstream controller.
            try {
              stream.error(new Error("Audio stream unavailable"));
            } catch {
              /* retired */
            }
          }
        },
        async cancel() {
          controller.abort();
          cleanup();
          await reader.cancel().catch(() => undefined);
        },
      });
      return new Response(body, {
        status: upstream.status,
        headers: responseHeaders,
      });
    } catch (error) {
      if (
        error instanceof AudiobookPublisherError &&
        error.kind === "insecure_audio_source" &&
        this.sources.get(key) === source &&
        !controller.signal.aborted
      ) {
        source.onPolicyFailure?.();
        source.onPolicyFailure = undefined;
      }
      controller.abort();
      await upstream?.body?.cancel().catch(() => undefined);
      cleanup();
      return deny(502);
    } finally {
      finishOpening?.();
    }
  }
}

export function registerPodcastMediaIpc({
  ipcMain,
  transport,
  assertTrustedIpcSender,
}: {
  ipcMain: IpcMain;
  transport: PodcastMediaTransport;
  assertTrustedIpcSender: (event: IpcMainInvokeEvent, channel: string) => void;
}): void {
  const observed = new Set<number>();
  ipcMain.handle(IPC_CHANNELS.createPodcastMediaUrl, (event, url: unknown) => {
    assertTrustedIpcSender(event, IPC_CHANNELS.createPodcastMediaUrl);
    const owner = event.sender.id;
    if (!observed.has(owner)) {
      observed.add(owner);
      event.sender.once("destroyed", () => {
        transport.release(owner);
        observed.delete(owner);
      });
      event.sender.on(
        "did-start-navigation",
        (_event, _url, inPlace, mainFrame) => {
          if (mainFrame && !inPlace) transport.release(owner);
        },
      );
    }
    let mediaUrl: string | null = null;
    mediaUrl = transport.create(owner, url, () => {
      if (mediaUrl && !event.sender.isDestroyed())
        event.sender.send(IPC_CHANNELS.podcastMediaFailure, {
          mediaUrl,
          errorCode: "insecure_audio_source",
        });
    });
    return mediaUrl;
  });
  ipcMain.handle(IPC_CHANNELS.releasePodcastMediaUrl, (event, url: unknown) => {
    assertTrustedIpcSender(event, IPC_CHANNELS.releasePodcastMediaUrl);
    if (typeof url === "string") transport.release(event.sender.id, url);
  });
}
