/** @vitest-environment jsdom */

import { act, cleanup, render, screen, within } from "@testing-library/react";
import { authService } from "@noquitlingo/api";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@noquitlingo/shared/client-cache";
import { setComicOcrProvider } from "../../utils/deviceComicOcr";
import userEvent from "@testing-library/user-event";
import { createI18nRuntime } from "@noquitlingo/i18n";
import { I18nProvider } from "@noquitlingo/i18n/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const settings = vi.hoisted(() => ({
  betaFeaturesEnabled: true,
  offered: true,
  outage: false,
}));
const saved = vi.hoisted(() => ({ restore: vi.fn(), cache: vi.fn() }));
vi.mock("../../api/deviceComicOcr", () => ({
  restoreSavedDeviceComic: saved.restore,
}));
vi.mock("../../lib/webClientCache", () => ({ getWebClientCache: saved.cache }));
vi.mock("@noquitlingo/shared/client-policy", () => ({
  useBetaOptInAvailable: () => settings.offered,
  useInitialClientPolicyOutage: () => settings.outage,
}));
vi.mock("../../context/GlobalContext", () => ({
  useGlobalState: () => ({ state: { settings } }),
}));
beforeEach(() => {
  settings.betaFeaturesEnabled = true;
  settings.offered = true;
  settings.outage = false;
});
afterEach(cleanup);

import { LibraryCategoryNav } from "./LibraryCategoryNav";

function LocationProbe() {
  return <output data-testid="location">{useLocation().pathname}</output>;
}

describe("LibraryCategoryNav", () => {
  it("exposes the three Library domain hubs and marks the active category", async () => {
    const runtime = await createI18nRuntime({ locale: "en-US" });
    const user = userEvent.setup();

    render(
      <I18nProvider runtime={runtime}>
        <MemoryRouter initialEntries={["/comic"]}>
          <LibraryCategoryNav activeCategory="comics" />
          <LocationProbe />
        </MemoryRouter>
      </I18nProvider>,
    );

    const nav = screen.getByRole("navigation", { name: "Library" });
    const links = within(nav).getAllByRole("link");
    expect(
      links.map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual([
      ["Books", "/library"],
      ["Audiobooks", "/audiobook"],
      ["Comics (Beta)", "/comic"],
    ]);
    expect(
      within(nav)
        .getByRole("link", { name: "Comics (Beta)" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(within(nav).queryByRole("link", { name: "Podcasts" })).toBeNull();

    await user.click(within(nav).getByRole("link", { name: "Audiobooks" }));
    expect(screen.getByTestId("location").textContent).toBe("/audiobook");
  });

  it("removes Comics when Beta is disabled", async () => {
    settings.betaFeaturesEnabled = false;
    const runtime = await createI18nRuntime({ locale: "en-US" });
    render(
      <I18nProvider runtime={runtime}>
        <MemoryRouter>
          <LibraryCategoryNav activeCategory="books" />
        </MemoryRouter>
      </I18nProvider>,
    );
    expect(screen.queryByRole("link", { name: /Comics/ })).toBeNull();
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(
      ["Books", "Audiobooks"],
    );
  });

  it("offers only a saved comic during an outage and withdraws it on opt-out or provider change", async ({
    onTestFinished,
  }) => {
    const runtime = await createI18nRuntime({ locale: "en-US" });
    const cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope("reader");
    saved.cache.mockReturnValue(cache);
    saved.restore.mockResolvedValue({
      itemId: "book",
      title: "Saved book",
      revision: "rev",
    });
    vi.stubGlobal("noQuitLingoDesktop", { comicOcr: {} });
    const localOnly = vi
      .spyOn(authService, "hasHostLocalSubject")
      .mockReturnValue(false);
    onTestFinished(() => {
      cache.dispose();
      vi.unstubAllGlobals();
      localOnly.mockRestore();
      localStorage.clear();
    });
    setComicOcrProvider("reader", "device");
    settings.offered = false;
    const nav = () => (
      <I18nProvider runtime={runtime}>
        <MemoryRouter>
          <LibraryCategoryNav activeCategory="books" />
        </MemoryRouter>
      </I18nProvider>
    );
    const view = render(nav());
    expect(saved.restore).not.toHaveBeenCalled();
    settings.outage = true;
    view.rerender(nav());
    const link = await screen.findByRole("link", { name: "Saved book" });
    expect(link.getAttribute("href")).toBe("/comic/book");
    expect(screen.queryByRole("link", { name: /Comics/ })).toBeNull();
    act(() => setComicOcrProvider("reader", "server"));
    expect(screen.queryByText("Saved book")).toBeNull();
    settings.betaFeaturesEnabled = false;
    act(() => setComicOcrProvider("reader", "device"));
    settings.betaFeaturesEnabled = true;
    localOnly.mockReturnValue(true);
    view.rerender(nav());
    expect(saved.restore).toHaveBeenCalledOnce();
  });

  it("keeps the category rail horizontally scrollable in RTL locales", async () => {
    const runtime = await createI18nRuntime({ locale: "ar-SA" });

    render(
      <I18nProvider runtime={runtime}>
        <MemoryRouter initialEntries={["/library"]}>
          <LibraryCategoryNav activeCategory="books" />
        </MemoryRouter>
      </I18nProvider>,
    );

    const nav = screen.getByRole("navigation", { name: "المكتبة" });
    const rail = nav.firstElementChild;
    expect(rail?.classList.contains("overflow-x-auto")).toBe(true);
    expect(within(nav).getAllByRole("link")).toHaveLength(3);
    expect(
      within(nav)
        .getByRole("link", { name: "الكتب" })
        .getAttribute("aria-current"),
    ).toBe("page");
  });
});
