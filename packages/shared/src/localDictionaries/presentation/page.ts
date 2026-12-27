import {
  dictionaryThemeCss,
  safeId,
  validatePreparedDictionaryDocument,
  type DictionaryPresentationSession,
  type PreparedDictionaryDocument,
  type ResolvedDictionaryTheme,
} from "./policy";
export const presentationAssetBase = (
  platform: "desktop" | "android",
  presentationId: string,
  capability: string,
) =>
  `${platform === "desktop" ? "noquitlingo-dictionary://assets" : "https://appassets.androidplatform.net"}/dictionary/${presentationId}/${capability}/asset/`;
export function validPresentationSession(
  session: DictionaryPresentationSession,
) {
  return (
    !!session &&
    safeId(session.presentationId) &&
    safeId(session.capability) &&
    session.capability.length >= 32 &&
    ["desktop", "android"].some(
      (platform) =>
        session.assetBase ===
        presentationAssetBase(
          platform as "desktop" | "android",
          session.presentationId,
          session.capability,
        ),
    )
  );
}
export function dictionaryPresentationCsp(
  assetBase: string,
  bridgeHash: string,
) {
  if (
    !/^[A-Za-z0-9+/]{43}=$/.test(bridgeHash) ||
    !/^(noquitlingo-dictionary:\/\/assets|https:\/\/appassets\.androidplatform\.net)\/dictionary\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+\/asset\/$/.test(
      assetBase,
    )
  )
    throw new Error("invalid-request");
  return `default-src 'none'; script-src 'sha256-${bridgeHash}'; style-src 'unsafe-inline'; img-src ${assetBase}; font-src ${assetBase}; media-src ${assetBase}; connect-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'`;
}
const attr = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;");
/** Escape raw-text terminators in CSS. HTML was already inertly prepared; the
 * packaged bridge is app-authored bytes, never derived from dictionary content. */
export function createDictionaryPage(options: {
  session: DictionaryPresentationSession;
  prepared: PreparedDictionaryDocument;
  theme: ResolvedDictionaryTheme;
  preserveColors: boolean;
  bridge: string;
  bridgeHash: string;
}) {
  if (
    !validPresentationSession(options.session) ||
    options.bridge.length > 8192 ||
    /<\/script/i.test(options.bridge)
  )
    throw new Error("invalid-request");
  validatePreparedDictionaryDocument(options.prepared);
  const css = dictionaryThemeCss(options.theme, options.preserveColors);
  const style = (text: string) => text.replaceAll("<", "\\3c ");
  const theme = `<style id="ld-theme">${style(css)}</style>`;
  const loading =
    "<style>html[data-ld-pending] body{opacity:0!important;pointer-events:none!important}</style>";
  const source = `<style>${style(options.prepared.css)}</style>`;
  const csp = dictionaryPresentationCsp(
    options.session.assetBase,
    options.bridgeHash,
  );
  return `<!doctype html><html lang="en-US" dir="ltr" data-ld-pending><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${attr(csp)}"><meta name="referrer" content="no-referrer">${options.preserveColors ? theme + source : source + theme}${loading}<script data-presentation="${options.session.presentationId}" data-capability="${options.session.capability}" data-assets="${attr(options.session.assetBase)}">${options.bridge}</script></head><body>${options.prepared.html}</body></html>`;
}
export type DictionaryViewerEvent = {
  type:
    | "ready"
    | "media-error"
    | "asset-error"
    | "style-error"
    | "close"
    | "retired"
    | "scroll"
    | "action";
  presentationId: string;
  capability: string;
  value?: number | string;
};
export function validateDictionaryViewerEvent(
  raw: unknown,
  session: DictionaryPresentationSession,
): DictionaryViewerEvent | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const event = raw as DictionaryViewerEvent;
  if (
    event.presentationId !== session.presentationId ||
    event.capability !== session.capability
  )
    return;
  const keys = Object.keys(event).sort().join();
  if (
    [
      "ready",
      "media-error",
      "asset-error",
      "style-error",
      "close",
      "retired",
    ].includes(event.type) &&
    keys === "capability,presentationId,type"
  )
    return event;
  if (
    event.type === "action" &&
    keys === "capability,presentationId,type,value" &&
    typeof event.value === "string" &&
    /^l\d{1,3}$/.test(event.value)
  )
    return event;
  if (
    event.type === "scroll" &&
    keys === "capability,presentationId,type,value" &&
    typeof event.value === "number" &&
    Number.isFinite(event.value) &&
    event.value >= 0 &&
    event.value <= 33_554_432
  )
    return event;
}
