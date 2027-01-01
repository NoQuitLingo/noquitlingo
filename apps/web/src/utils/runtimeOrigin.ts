import {
  normalizeBackendOrigin,
  validateBackendOriginInput,
} from "@noquitlingo/shared/accounts";
import { isDesktopRuntime } from "./desktopBridge";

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

export function getOfficialCloudApiOrigin(): string {
  // Only a new Desktop connection consumes the cloud build setting. The
  // renderer origin remains the website / legacy same-origin identity.
  const configured = import.meta.env.VITE_NOQUITLINGO_CLOUD_API_ORIGIN;
  const legacy = import.meta.env.VITE_OFFICIAL_CLOUD_API_ORIGIN;
  // Never redirect a blank or invalid override to production.
  if (
    import.meta.env.DEV &&
    import.meta.env.MODE === "development" &&
    configured === undefined &&
    legacy === undefined &&
    isDesktopRuntime()
  ) {
    return "https://api.noquitlingo.net";
  }
  const selected = validateBackendOriginInput(
    configured?.trim() || legacy || "",
  );
  return selected.ok ? selected.origin : "";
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
