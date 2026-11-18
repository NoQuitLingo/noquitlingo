import type { FileHandle } from "expo-file-system";

function failure(code: string) {
  return Object.assign(new Error(code), { code });
}

/** Validate every publisher hop. The device OS, not the backend, resolves DNS. */
function publisherUrl(value: string, base?: URL): URL {
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    throw failure("download_source_invalid");
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const octets = /^\d+\.\d+\.\d+\.\d+$/.test(host)
    ? host.split(".").map(Number)
    : null;
  const privateV4 =
    octets &&
    (octets[0] === 0 ||
      octets[0] === 10 ||
      octets[0] === 127 ||
      octets[0] >= 224 ||
      (octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127) ||
      (octets[0] === 169 && octets[1] === 254) ||
      (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
      (octets[0] === 192 && [0, 168].includes(octets[1])) ||
      (octets[0] === 198 && [18, 19].includes(octets[1])) ||
      (octets[0] === 198 && octets[1] === 51 && octets[2] === 100) ||
      (octets[0] === 203 && octets[1] === 0 && octets[2] === 113));
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    /(^|\.)(localhost|local|internal|lan)$/.test(host) ||
    privateV4 ||
    // Fail closed for IP-literal IPv6 (including mapped/transition forms).
    // Normal publisher hostnames can still resolve over IPv6 on the device.
    host.startsWith("[") ||
    !host.includes(".")
  )
    throw failure("download_source_invalid");
  return url;
}

export interface AudiobookFileTransferInput {
  url: string;
  destination: string;
  signal: AbortSignal;
  assertCurrent: () => void;
  maxBytes: number;
  freeBytes: number;
  kind: "audio" | "cover";
  publisher: boolean;
  // Only the same-backend cover caller may supply a token. Publisher and relay
  // transfers use no app headers/cookies; redirects never inherit credentials.
  backendToken?: string | null;
  onProgress?: (received: number, total: number | null) => void;
}

/** Bounded staging transfer; the caller owns hash verification and publication. */
export async function transferAudiobookFile(input: AudiobookFileTransferInput) {
  const controller = new AbortController();
  let timedOut = false;
  const abort = () => controller.abort();
  input.signal.addEventListener("abort", abort, { once: true });
  if (input.signal.aborted) abort();
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const resetIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      timedOut = true;
      abort();
    }, 30_000);
  };
  const lifetime = setTimeout(
    () => {
      timedOut = true;
      abort();
    },
    2 * 60 * 60 * 1000,
  );
  const assertCurrent = () => {
    input.assertCurrent();
    if (input.signal.aborted)
      throw Object.assign(failure("download_cancelled"), {
        name: "AbortError",
      });
    if (timedOut) throw failure("ETIMEDOUT");
  };
  let handle: FileHandle | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let response:
    Awaited<ReturnType<(typeof import("expo/fetch"))["fetch"]>> | undefined;
  try {
    assertCurrent();
    const [{ fetch: expoFetch }, { File, FileMode }] = await Promise.all([
      import("expo/fetch"),
      import("expo-file-system"),
    ]);
    assertCurrent();
    if (input.publisher && input.backendToken)
      throw failure("download_source_invalid");
    let url = input.publisher ? publisherUrl(input.url) : new URL(input.url);
    for (let redirects = 0; ; redirects++) {
      assertCurrent();
      resetIdle();
      response = await expoFetch(url.href, {
        signal: controller.signal,
        credentials: "omit",
        redirect: "manual",
        headers: {
          "Accept-Encoding": "identity",
          ...(!input.publisher && input.backendToken
            ? { Authorization: `Bearer ${input.backendToken}` }
            : {}),
        },
      });
      assertCurrent();
      if (![301, 302, 303, 307, 308].includes(response.status)) break;
      await response.body?.cancel();
      if (!input.publisher || redirects >= 5)
        throw failure("download_source_invalid");
      const location = response.headers.get("location");
      if (!location) throw failure("download_source_invalid");
      const next = publisherUrl(location, url);
      if (url.protocol === "https:" && next.protocol !== "https:")
        throw failure("download_source_invalid");
      url = next;
    }
    if (response.status !== 200)
      throw Object.assign(failure("download_transport_failed"), {
        status: response.status,
      });
    const declared = response.headers.get("content-length");
    const total = declared === null ? null : Number(declared);
    const encoding = response.headers.get("content-encoding");
    const type = response.headers.get("content-type");
    if (
      (declared !== null &&
        (!/^\d+$/.test(declared) ||
          !Number.isSafeInteger(total) ||
          total! <= 0)) ||
      (encoding && encoding.toLowerCase() !== "identity") ||
      (type &&
        !(
          input.kind === "audio"
            ? /^(audio\/|application\/(octet-stream|ogg)\b)/i
            : /^image\//i
        ).test(type))
    )
      throw failure("download_verification_failed");
    if (total !== null && total > input.maxBytes)
      throw failure("download_too_large");
    if (total !== null && total > input.freeBytes)
      throw failure("insufficient_storage");
    if (!response.body) throw failure("download_verification_failed");
    const file = new File(input.destination);
    file.create({ overwrite: true });
    handle = file.open(FileMode.WriteOnly);
    reader = response.body.getReader();
    let received = 0;
    for (;;) {
      assertCurrent();
      resetIdle();
      const chunk = await reader.read();
      assertCurrent();
      if (chunk.done) break;
      received += chunk.value.byteLength;
      if (received > input.maxBytes) throw failure("download_too_large");
      if (received > input.freeBytes) throw failure("insufficient_storage");
      if (total !== null && received > total)
        throw failure("download_verification_failed");
      handle.writeBytes(chunk.value);
      input.onProgress?.(received, total);
    }
    if (
      received <= 0 ||
      handle.size !== received ||
      (total !== null && received !== total)
    )
      throw failure("download_verification_failed");
    const headers = Object.fromEntries(response.headers.entries());
    return {
      uri: input.destination,
      status: response.status,
      headers,
      byteSize: received,
    };
  } catch (error) {
    assertCurrent();
    throw error;
  } finally {
    clearTimeout(idleTimer);
    clearTimeout(lifetime);
    input.signal.removeEventListener("abort", abort);
    controller.abort();
    try {
      await (reader
        ? reader.cancel().catch(() => undefined)
        : response?.body?.cancel().catch(() => undefined));
    } finally {
      try {
        reader?.releaseLock();
      } finally {
        handle?.close();
      }
    }
  }
}
