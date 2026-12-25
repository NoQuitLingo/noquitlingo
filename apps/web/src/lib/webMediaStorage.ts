import {
  createFileMediaStorage,
  isMediaFileId,
  isOwnedMediaFileId,
  sniffCachedImage,
  type MediaFiles,
  type MediaInvalidation,
  isMediaInvalidation,
} from "@noquitlingo/shared/client-cache";
import { createIndexedDbMediaIndex } from "./indexedDbMediaIndex";

const FILE_CACHE = "noquitlingo-client-media-files-v1";
const LOCK = "noquitlingo-client-media-files-and-index-v1";
const PREFIX = "/__noquitlingo_client_media__/";

export async function createWebMediaStorage() {
  if (!navigator.locks || !globalThis.caches || !crypto.getRandomValues)
    throw new Error("Media cache unavailable");
  const index = await createIndexedDbMediaIndex();
  let cache: Cache;
  try {
    cache = await caches.open(FILE_CACHE);
  } catch (error) {
    index.close();
    throw error;
  }
  const url = (id: string) => {
    if (!isOwnedMediaFileId(id)) throw new Error("Media cache unavailable");
    return new URL(`${PREFIX}${id}`, location.origin).href;
  };
  // Only live leases retain a Blob, not another hot tier or durable cache.
  // A file ID is immutable. Revalidation may reopen it while views still use it.
  const leases = new Map<
    string,
    { uri: string; bytes: number; references: number }
  >();
  const files: MediaFiles = {
    async publish(bytes, mime) {
      if (sniffCachedImage(bytes) !== mime)
        throw new Error("Media cache unavailable");
      const id = `${Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("")}.image`;
      await cache.put(
        url(id),
        new Response(new Uint8Array(bytes), {
          headers: {
            "Content-Type": mime,
            "Content-Length": String(bytes.byteLength),
          },
        }),
      );
      return id;
    },
    async matches(id, bytes) {
      const response = await cache.match(url(id));
      if (!response) return false;
      const blob = await response.blob();
      if (blob.size !== bytes.byteLength) return false;
      const stored = new Uint8Array(await blob.arrayBuffer());
      return stored.every((byte, index) => byte === bytes[index]);
    },
    async open(id) {
      if (!isMediaFileId(id)) throw new Error("Media cache unavailable");
      // Still check physical presence: a warm lease cannot conceal reclaimed
      // storage or turn a 304 without a file into a successful disk read.
      const response = await cache.match(url(id));
      if (!response) return null;
      const blob = await response.blob();
      let held = leases.get(id);
      if (!held || held.bytes !== blob.size) {
        held = {
          uri: URL.createObjectURL(blob),
          bytes: blob.size,
          references: 0,
        };
        leases.set(id, held);
      }
      const owner = held;
      owner.references++;
      let released = false;
      return {
        uri: owner.uri,
        bytes: owner.bytes,
        release() {
          if (released) return;
          released = true;
          if (--owner.references === 0) {
            if (leases.get(id) === owner) leases.delete(id);
            URL.revokeObjectURL(owner.uri);
          }
        },
      };
    },
    async remove(id) {
      await cache.delete(url(id));
    },
    async list() {
      return (await cache.keys()).flatMap((request) => {
        const key = new URL(request.url);
        const id = key.pathname.slice(PREFIX.length);
        return key.origin === location.origin &&
          key.pathname.startsWith(PREFIX) &&
          isOwnedMediaFileId(id)
          ? [id]
          : [];
      });
    },
  };
  const storage = createFileMediaStorage(index, files, {
    exclusive: async (work) =>
      await navigator.locks.request(LOCK, { mode: "exclusive" }, work),
  });
  const peers =
    typeof BroadcastChannel === "function"
      ? new BroadcastChannel("noquitlingo-client-media-invalidation-v1")
      : null;
  const listeners = new Set<(change: MediaInvalidation) => void>();
  if (peers)
    peers.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (isMediaInvalidation(data))
        for (const listener of listeners) listener(data);
    };
  return {
    ...storage,
    async invalidate(
      scope: string,
      key?: string,
      reason?: MediaInvalidation["reason"],
    ) {
      await storage.invalidate(scope, key);
      peers?.postMessage({ scope, key, reason });
    },
    subscribe(listener: (change: MediaInvalidation) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close() {
      index.close();
      peers?.close();
      listeners.clear();
    },
  };
}
