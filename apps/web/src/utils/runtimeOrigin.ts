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

export function isWebsiteAuthBackend(baseUrl: string): boolean {
  try {
    const websiteOrigin = getRuntimeOrigin();
    const url = new URL(baseUrl || websiteOrigin);
    return (
      url.origin === websiteOrigin &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}
