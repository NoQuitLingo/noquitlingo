import { isConnectedOnlyDesktop } from "../utils/desktopCapabilities";

/** Decorative Web fonts and PWA installation belong to the browser app, not
 * the native PDF shell. Neither is a prerequisite for rendering document bytes. */
export function initializeBrowserAssets(): void {
  if (!document.getElementById("noquitlingo-browser-fonts")) {
    const stylesheet = document.createElement("link");
    stylesheet.id = "noquitlingo-browser-fonts";
    stylesheet.rel = "stylesheet";
    stylesheet.href =
      "https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&family=JetBrains+Mono:wght@400;500;700&family=Merriweather:ital,wght@0,300;0,400;0,700;0,900;1,300;1,400&display=swap";
    document.head.append(stylesheet);
  }

  // The installed Windows UI is already offline and updates with the binary.
  if (
    import.meta.env.PROD &&
    !isConnectedOnlyDesktop() &&
    "serviceWorker" in navigator
  ) {
    const register = () => {
      // Preserve the existing load-time registration and auto-update worker
      // policy without forcing a browser reload or deleting existing stores.
      void navigator.serviceWorker
        .register(`${import.meta.env.BASE_URL}sw.js`, {
          scope: import.meta.env.BASE_URL,
        })
        .catch(() => {
          // Optional offline shell installation cannot fail an online reader.
        });
    };
    if (document.readyState === "complete") register();
    else window.addEventListener("load", register, { once: true });
  }
}
