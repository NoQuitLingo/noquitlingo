import { normalizeBackendOrigin } from "@lumoralingo/shared/accounts";

export function getRuntimeOrigin(): string {
  const locationHref =
    typeof globalThis !== "undefined" &&
    typeof globalThis.location?.href === "string"
      ? globalThis.location.href
      : "http://localhost/";

  try {
    return normalizeBackendOrigin(new URL(locationHref).origin);
  } catch {
    return "http://localhost";
  }
}
