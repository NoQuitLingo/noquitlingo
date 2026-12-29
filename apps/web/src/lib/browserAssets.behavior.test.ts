import { afterEach, describe, expect, it, vi } from "vitest";
import { initializeBrowserAssets } from "./browserAssets";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  document.getElementById("noquitlingo-browser-fonts")?.remove();
});

describe("browser-only optional assets", () => {
  it("loads authored Web fonts once without awaiting the stylesheet", () => {
    vi.stubEnv("PROD", false);
    initializeBrowserAssets();
    initializeBrowserAssets();
    const links = document.querySelectorAll<HTMLLinkElement>(
      "#noquitlingo-browser-fonts",
    );
    expect(links).toHaveLength(1);
    expect(links[0].rel).toBe("stylesheet");
    expect(new URL(links[0].href).hostname).toBe("fonts.googleapis.com");
    expect(links[0].href).toContain("display=swap");
  });

  it("registers the production worker even if lazy browser startup follows load", async () => {
    vi.stubEnv("PROD", true);
    vi.stubEnv("BASE_URL", "/");
    vi.spyOn(document, "readyState", "get").mockReturnValue("complete");
    const register = vi.fn().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("navigator", { serviceWorker: { register } });
    initializeBrowserAssets();
    expect(register).toHaveBeenCalledExactlyOnceWith("/sw.js", { scope: "/" });
    await Promise.resolve(); // A rejected optional registration is handled.
  });

  it.each([true, false])(
    "skips the worker on Desktop (connectedOnly=%s)",
    (connectedOnly) => {
      vi.stubEnv("PROD", true);
      vi.spyOn(document, "readyState", "get").mockReturnValue("complete");
      vi.stubGlobal("noQuitLingoDesktop", { connectedOnly });
      const register = vi.fn();
      vi.stubGlobal("navigator", { serviceWorker: { register } });
      initializeBrowserAssets();
      expect(register).not.toHaveBeenCalled();
    },
  );

  it("retains load-time registration when the browser is still loading", () => {
    vi.stubEnv("PROD", true);
    vi.stubEnv("BASE_URL", "/");
    vi.spyOn(document, "readyState", "get").mockReturnValue("interactive");
    const register = vi.fn().mockResolvedValue({});
    vi.stubGlobal("navigator", { serviceWorker: { register } });
    initializeBrowserAssets();
    expect(register).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("load"));
    window.dispatchEvent(new Event("load"));
    expect(register).toHaveBeenCalledOnce();
  });
});
