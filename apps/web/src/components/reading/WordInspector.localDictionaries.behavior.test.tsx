import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getWordContexts, getWordUsages } from "../../api/client";
import WordInspector from "./WordInspector";
import { WebThemeContext } from "../../theme/webThemeContext";
import { resolveDictionaryWebTheme } from "../../theme/dictionaryWebTheme";
import type {
  LocalDictionaryRequest,
  LocalDictionaryResponse,
} from "@noquitlingo/shared/local-dictionaries";
import { presentationAssetBase } from "@noquitlingo/shared/local-dictionaries/presentation";
vi.mock("../../api/client", () => ({
  getWordContexts: vi.fn().mockResolvedValue([]),
  getWordUsages: vi.fn().mockResolvedValue([]),
}));
const nano = vi.hoisted(() => ({
  play: vi.fn().mockResolvedValue(undefined),
  stop: vi.fn(),
  unlock: vi.fn(),
}));
vi.mock("../../services/NanoSpeechService", () => ({
  webNanoPreparation: {
    getStatus: () => "ready",
    subscribe: () => () => undefined,
    retry: vi.fn().mockResolvedValue(true),
  },
  NanoPlaybackSession: class {
    play = nano.play;
    stop = nano.stop;
    unlock = nano.unlock;
  },
}));
const base = {
  selectedWord: "us",
  isInspecting: false,
  onClose: vi.fn(),
  onMarkAsKnown: vi.fn(),
  onLookupTerm: vi.fn(),
  currentSentenceContext: "US and us.",
};
const source = (id: string) => ({
  sourceId: `device:${id}`,
  displayName: id,
  source: { origin: "device" as const, installationId: id },
  revision: "r1",
  found: true,
  entries: [],
  status: "found" as const,
  body: {
    kind: "html" as const,
    documents: [{ documentId: id + "doc", headword: "US" }],
    total: 1,
  },
});
const request = vi.fn(
  async (r: LocalDictionaryRequest): Promise<LocalDictionaryResponse> => {
    if (r.operation === "presentation-begin")
      return {
        status: "ok",
        data: {
          presentationId: r.installationId,
          capability: "x".repeat(43),
          assetBase: presentationAssetBase(
            "desktop",
            r.installationId,
            "x".repeat(43),
          ),
        },
      };
    if (r.operation === "document")
      return {
        status: "ok",
        data: {
          installationId: r.installationId,
          revision: r.revision,
          documentId: r.documentId,
          headword: "US",
          text: '<p>US</p><a href="entry://A">A</a><script>fetch("https://bad")</script>',
          stylesheets: [],
        },
      };
    if (r.operation === "presentation-publish")
      return {
        status: "ok",
        data: {
          url:
            presentationAssetBase(
              "desktop",
              r.presentationId,
              r.capability,
            ).slice(0, -6) + "document",
        },
      };
    if (r.operation === "presentation-theme")
      return {
        status: "ok",
        data: { css: "body{color:red}", preserveColors: false },
      };
    if (r.operation === "presentation-action")
      return {
        status: "ok",
        data: { link: { id: r.linkId, kind: "entry", word: "A" } },
      };
    return { status: "ok", data: null };
  },
);
let styles: HTMLStyleElement;
beforeEach(() => {
  styles = document.createElement("style");
  styles.textContent = readFileSync(
    resolve(
      process.cwd(),
      "../../packages/ui-tokens/generated/css/variables.css",
    ),
    "utf8",
  ).replace(/@import[^;]+;/g, "");
  document.head.append(styles);
  expect(
    resolveDictionaryWebTheme({ themeId: "light", colorScheme: "light" })
      .background,
  ).not.toBe("");
  vi.clearAllMocks();
  window.noQuitLingoDesktop = {
    localDictionaries: {
      available: true,
      request,
      subscribe: () => () => undefined,
    },
  } as unknown as NonNullable<Window["noQuitLingoDesktop"]>;
});
afterEach(() => {
  styles.remove();
  delete window.noQuitLingoDesktop;
  vi.unstubAllGlobals();
});
describe("linked dictionary in existing Web inspector", () => {
  it("explains how to add a local dictionary for private comic text without an online lookup", async () => {
    render(
      <WordInspector
        {...base}
        lookupSourceMeta={{ sourceType: "comic", sourceId: "comic:42:0" }}
        inspectorData={{
          word: "us",
          lookupPolicy: "local-only",
          found: false,
          sources: [],
          dictionaryState: "unavailable",
          dictionaryReason: "missing_resource",
        }}
      />,
    );
    expect(
      await screen.findByText(/No local dictionaries are available/),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "Open Settings" })).toHaveAttribute(
      "href",
      "/settings/device-dictionaries",
    );
    expect(screen.queryByText("Couldn't load definitions.")).toBeNull();
    expect(getWordContexts).not.toHaveBeenCalled();
    expect(getWordUsages).not.toHaveBeenCalled();
  });
  it("resolves semantic Web CSS themes without rereading a mounted definition", async () => {
    const props = {
      ...base,
      inspectorData: {
        word: "US",
        found: true,
        lookupPolicy: "local-only" as const,
        sources: [source("one")],
      },
    };
    const { rerender } = render(
      <WebThemeContext.Provider
        value={{ themeId: "light", colorScheme: "light" }}
      >
        <WordInspector {...props} />
      </WebThemeContext.Provider>,
    );
    const frame = await screen.findByTitle("Dictionary content");
    rerender(
      <WebThemeContext.Provider
        value={{ themeId: "dark", colorScheme: "dark" }}
      >
        <WordInspector {...props} />
      </WebThemeContext.Provider>,
    );
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: "presentation-theme",
          theme: expect.objectContaining({ colorScheme: "dark" }),
        }),
      ),
    );
    expect(screen.getByTitle("Dictionary content")).toBe(frame);
    expect(
      request.mock.calls.filter(([r]) => r.operation === "document"),
    ).toHaveLength(1);
    const command = request.mock.calls
      .map(([r]) => r)
      .find(
        (r) =>
          r.operation === "presentation-theme" &&
          r.theme.colorScheme === "dark",
      );
    if (command?.operation !== "presentation-theme")
      throw new Error("missing-theme-request");
    expect(command.theme.background).not.toContain("var(");
  });
  it("mounts one sandboxed body, keeps exact case/provenance, ignores sibling-frame events, and retires hidden bodies", async () => {
    const { container, unmount } = render(
      <WordInspector
        {...base}
        inspectorData={{
          word: "US",
          found: true,
          lookupPolicy: "local-only",
          sources: [source("one"), source("two")],
        }}
      />,
    );
    const frame = await screen.findByTitle("Dictionary content");
    expect(frame.tagName).toBe("IFRAME");
    expect(frame).toHaveAttribute("sandbox", "allow-scripts");
    expect(frame).toHaveAttribute("referrerpolicy", "no-referrer");
    expect(frame).not.toHaveAttribute("srcdoc");
    expect(container.querySelectorAll("iframe")).toHaveLength(1);
    expect(container.querySelector("script")).toBeNull();
    expect(screen.getByText("US")).toBeVisible();
    expect(screen.queryByLabelText("Play pronunciation for us")).toBeNull();
    const event = {
      type: "action",
      presentationId: "one",
      capability: "x".repeat(43),
      value: "l0",
    };
    act(() =>
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: "null",
          source: window,
          data: event,
        }),
      ),
    );
    expect(
      request.mock.calls.filter(([r]) => r.operation === "presentation-action"),
    ).toHaveLength(0);
    act(() =>
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: "https://bad.test",
          source: (frame as HTMLIFrameElement).contentWindow,
          data: event,
        }),
      ),
    );
    expect(
      request.mock.calls.filter(([r]) => r.operation === "presentation-action"),
    ).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "two" }));
    await waitFor(() =>
      expect(screen.getByTitle("Dictionary content")).toHaveAttribute(
        "src",
        expect.stringContaining("/two/"),
      ),
    );
    expect(container.querySelectorAll("iframe")).toHaveLength(1);
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "presentation-close",
        presentationId: "one",
      }),
    );
    const active = screen.getByTitle("Dictionary content") as HTMLIFrameElement;
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: "null",
          source: active.contentWindow,
          data: { ...event, presentationId: "two" },
        }),
      );
    });
    await waitFor(() =>
      expect(base.onLookupTerm).toHaveBeenCalledWith("A", {
        sourceTerm: "US",
        relation: "dictionary-entry",
        dictionarySourceId: "device:two",
      }),
    );
    expect(getWordContexts).not.toHaveBeenCalled();
    expect(getWordUsages).not.toHaveBeenCalled();
    expect(nano.play).not.toHaveBeenCalled();
    unmount();
  });
  it("keeps app pronunciation available for an active device dictionary tab", async () => {
    render(
      <WordInspector
        {...base}
        inspectorData={{
          word: "US",
          found: true,
          lookupPolicy: "selected-online",
          sources: [source("one")],
        }}
      />,
    );
    await screen.findByTitle("Dictionary content");
    fireEvent.click(screen.getByLabelText("Play pronunciation for us"));
    await waitFor(() =>
      expect(nano.play).toHaveBeenCalledWith(
        "us",
        "eleanor",
        expect.any(Function),
      ),
    );
  });
  it("waits neutrally for linked results, then prefers a ready definition without losing explicit recovery", () => {
    const retry = vi.fn();
    const pending = {
      ...source("one"),
      found: false,
      status: "pending",
      body: undefined,
    };
    const ready = {
      ...source("two"),
      body: undefined,
      entries: [
        { headword: "us", senses: [{ definition: "backup definition" }] },
      ],
    };
    const panel = (sources: object[]) => (
      <WordInspector
        {...base}
        onRetryDictionary={retry}
        inspectorData={{
          word: "US",
          found: sources.includes(ready),
          lookupPolicy: "local-only",
          preferredSourceId: pending.sourceId,
          sources,
        }}
      />
    );
    const { rerender } = render(panel([pending]));
    expect(screen.getByRole("status")).toHaveTextContent("Retrieving data…");

    rerender(panel([pending, ready]));
    expect(screen.getByText("backup definition")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "one" }));
    expect(screen.getByText("Preparing lookup…")).toBeVisible();
    rerender(panel([{ ...pending, status: "error" }, ready]));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Couldn't load definitions.",
    );
    expect(screen.getByRole("link", { name: "Open Settings" })).toHaveAttribute(
      "href",
      "/settings/device-dictionaries",
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
    expect(screen.queryByText("backup definition")).toBeNull();
  });
});
