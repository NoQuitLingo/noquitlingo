import { authService } from "@lumoralingo/api";
import {
  CacheReadError,
  ClientReadCache,
  createCacheScope,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BrowserRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createWebLocalFixture,
  type WebLocalFixture,
} from "../../test/localDataFixture";
import { ToastProvider } from "../ui/Toast";
import SentenceStudy from "./SentenceStudy";

const chapter = {
  source_id: "epub:book@u8:0",
  title: "Arrival",
  sentence_count: 1,
  learning_language: "en",
};
const fixture = vi.hoisted(() => ({
  cache: null as unknown as ClientReadCache,
  load: vi.fn(),
  reopen: vi.fn(),
}));
vi.mock("../../lib/webClientCache", () => ({
  getWebClientCache: () => fixture.cache,
}));
vi.mock("@lumoralingo/shared", async (original) => ({
  ...(await original<typeof import("@lumoralingo/shared")>()),
  loadSentenceStudyContent: fixture.load,
  reopenContinueBook: fixture.reopen,
}));
vi.mock("./api", async (original) => ({
  ...(await original<typeof import("./api")>()),
  default: {
    getBooks: async () => ({ items: [{ id: "book", title: "Book" }] }),
    getLastSession: async () => ({ source_id: chapter.source_id }),
    getArticles: async () => ({ units: [chapter] }),
    detectCollocations: async () => ({ collocations: [] }),
  },
}));
vi.mock("../../context/GlobalContext", () => ({
  useGlobalState: () => ({ state: { settings: { learningLanguage: "en" } } }),
}));
vi.mock("../../context/PodcastContext", () => ({
  usePodcast: () => ({ currentEpisode: null }),
}));
vi.mock("../../hooks/useAiPermissions", () => {
  const permission = { allowed: false, canUse: () => false };
  return { useAiFeaturePermission: () => permission };
});
vi.mock("../../hooks/useHighlightState", () => {
  const empty = {
    wordbookWordSet: new Set(),
    masteredWordSet: new Set(),
    masteredPhraseSet: new Set(),
  };
  return { useHighlightState: () => empty };
});
vi.mock("../../hooks/useWordExplainer", () => {
  const explainer = { closeInspector: vi.fn(), setExtraContext: vi.fn() };
  return { useWordExplainer: () => explainer };
});

function content(revision = "first", supported = true) {
  const article = {
    id: chapter.source_id,
    source_type: "epub",
    title: chapter.title,
    core_revision: revision,
    blocks: [{ type: "paragraph", sentences: [revision] }],
    metadata: {
      learning_language: "en",
      capabilities: { supports_sentence_study: supported },
    },
  };
  return {
    article,
    core: article,
    progress: { current_index: 0 },
    bookmark: { subscribe: () => () => {}, dispose: vi.fn(), sync: vi.fn() },
  };
}

let business: WebLocalFixture;
function open(query = "") {
  window.history.replaceState({}, "", `/sentence-study${query}`);
  render(
    <BrowserRouter>
      <ToastProvider>
        <SentenceStudy />
      </ToastProvider>
    </BrowserRouter>,
    { wrapper: business.wrapper },
  );
}

beforeEach(async () => {
  HTMLElement.prototype.scrollTo = vi.fn();
  window.scrollTo = vi.fn();
  const scope = createCacheScope("https://study.test", "account-a");
  fixture.cache = new ClientReadCache(createMemoryCacheStorage());
  fixture.cache.setScope(scope);
  authService.setSessionScope(scope);
  business = await createWebLocalFixture(fixture.cache);
  fixture.reopen.mockReset().mockResolvedValue(undefined);
  fixture.load.mockReset().mockResolvedValue(content());
});
afterEach(() => {
  cleanup();
  business.dispose();
  fixture.cache.dispose();
  authService.setSessionScope(null);
  window.history.replaceState({}, "", "/");
});

describe("Sentence Study Continue visibility", () => {
  it("reopens an explicit chapter link only when retry reaches the study session", async () => {
    const user = userEvent.setup();
    fixture.load.mockRejectedValueOnce(new CacheReadError("unavailable"));
    open(`?source_id=${encodeURIComponent(chapter.source_id)}`);
    const retry = await screen.findByRole("button", {
      name: "Try loading book again",
    });
    expect(fixture.reopen).not.toHaveBeenCalled();
    await user.click(retry);
    expect(await screen.findByRole("button", { name: "Exit" })).toBeVisible();
    expect(fixture.reopen).toHaveBeenCalledExactlyOnceWith(chapter.source_id);
  });

  it("keeps a restored book hidden through a revision refresh until the reader chooses a chapter", async () => {
    const user = userEvent.setup();
    open();
    await screen.findByRole("button", { name: "Exit" });
    const revised = content("Revised");
    fixture.load.mockImplementationOnce(async ({ onCore }) => {
      onCore({ data: revised.core });
      return revised;
    });
    await act(() =>
      fixture.cache.invalidateScope(fixture.cache.getScope()!, [
        "reading-core",
      ]),
    );
    await screen.findByText("Revised");
    await user.click(screen.getByRole("button", { name: "Exit" }));
    const entry = await screen.findByRole("button", { name: /Arrival/ });
    expect(fixture.reopen).not.toHaveBeenCalled();
    await user.click(entry);
    expect(await screen.findByRole("button", { name: "Exit" })).toBeVisible();
    expect(fixture.reopen).toHaveBeenCalledExactlyOnceWith(chapter.source_id);
  });

  it("does not reopen a chapter that fails the study capability check", async () => {
    fixture.load.mockResolvedValueOnce(content("first", false));
    open(`?source_id=${encodeURIComponent(chapter.source_id)}`);
    expect(
      await screen.findByText(/not available for Sentence Study/),
    ).toBeVisible();
    expect(fixture.reopen).not.toHaveBeenCalled();
  });
});
