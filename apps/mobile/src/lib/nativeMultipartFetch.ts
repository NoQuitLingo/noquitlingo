import {
  AuthRuntimeChangedError,
  authService,
  type FetchImplementation,
} from "@lumoralingo/api";

// Expo's default fetch serializes multipart into JS bytes and rejects native URI
// parts. Use the same XHR fetch implementation that React Native uses so native
// networking streams the picker grant. Auth, routing, retries and cancellation
// still belong to the shared API client; this is never a global fetch override.
export const nativeMultipartFetch: FetchImplementation = async (
  input,
  init,
) => {
  const isRuntimeCurrent = authService.captureRuntimeGuard();
  const { fetch } = await import("whatwg-fetch");
  if (!isRuntimeCurrent()) throw new AuthRuntimeChangedError();
  return fetch(input, {
    ...init,
    // The shared client may use a different Headers implementation from the
    // XHR ponyfill. Preserve every admitted header across that boundary.
    headers: init?.headers
      ? Object.fromEntries(new Headers(init.headers).entries())
      : undefined,
  });
};
