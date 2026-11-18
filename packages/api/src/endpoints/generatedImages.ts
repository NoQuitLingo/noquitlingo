import { authService } from "../auth";

export const GENERATED_IMAGE_MAX_BYTES = 16 * 1024 * 1024;
export const GENERATED_IMAGE_READ_DEADLINE_MS = 15_000;
export const GENERATED_IMAGE_ACCEPT = "image/png, image/jpeg, image/webp";

/** Only the backend's credential-free, canonical word/context locator is trusted.
 * Decoding is for validation only; never resolve or fetch the decoded segment. */
export function canonicalGeneratedImagePath(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 4096) return null;
  const match =
    /^\/api\/generated-images\/([A-Za-z0-9._~-]|%[0-9A-F]{2})+\?context_hash=[0-9a-f]{16,64}$/.exec(
      value,
    );
  if (!match || match[0] !== value) return null;
  const segment = value.slice(
    "/api/generated-images/".length,
    value.indexOf("?"),
  );
  try {
    const word = decodeURIComponent(segment);
    if (
      !word.trim() ||
      word === "." ||
      word === ".." ||
      /[/\\\u0000-\u001f\u007f-\u009f]/.test(word)
    )
      return null;
    // RFC 3986 encoding matches the backend's quote(..., safe="").
    const encoded = encodeURIComponent(word).replace(
      /[!'()*]/g,
      (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    return encoded === segment ? value : null;
  } catch {
    return null;
  }
}

/** Live authenticated bytes, not a content-library grant or a persistent cache. */
export async function fetchProtectedGeneratedImage(
  path: string,
  options: { signal: AbortSignal },
): Promise<Response> {
  if (!canonicalGeneratedImagePath(path)) {
    throw new Error("Invalid generated image path");
  }
  options.signal.throwIfAborted();
  let ownedResponse: Response | undefined;
  const cancel = () => {
    void ownedResponse?.body?.cancel().catch(() => {});
  };
  options.signal.addEventListener("abort", cancel, { once: true });
  try {
    // AuthService owns fresh tokens, routing and installed platform headers. The
    // adapter only retains bodies that auth retirement/refresh might otherwise
    // reject before returning them to the view-owned streaming reader.
    const response = await authService.authFetch(
      path,
      {
        method: "GET",
        signal: options.signal,
        headers: { Accept: GENERATED_IMAGE_ACCEPT },
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
      },
      async (url, init) => {
        cancel(); // Retire a prior 401 body before the single authenticated retry.
        options.signal.throwIfAborted();
        ownedResponse = await globalThis.fetch(url, init);
        return ownedResponse;
      },
    );
    options.signal.throwIfAborted();
    if (
      response.redirected ||
      (response.status >= 300 && response.status < 400)
    ) {
      throw new Error("Invalid generated image response");
    }
    return response;
  } catch (error) {
    cancel();
    throw error;
  } finally {
    options.signal.removeEventListener("abort", cancel);
  }
}
