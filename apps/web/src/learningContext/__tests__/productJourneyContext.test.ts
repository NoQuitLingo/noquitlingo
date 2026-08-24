import { describe, expect, it } from "vitest";

import {
  PRODUCT_CONTEXT_ROUTES,
  resolveProductJourneyContext,
} from "../productJourneyContext";

const PRODUCT_ROUTE_EXAMPLES = [
  "/login",
  "/register",
  "/nav",
  "/sources",
  "/voice",
  "/reading",
  "/pdf/pdf-1",
  "/mobile-pdf/pdf-1",
  "/sentence-study",
  "/performance",
  "/review",
  "/review/sentences",
  "/settings",
  "/weak-points",
  "/podcast",
  "/podcast/search",
  "/podcast/feed/feed-1",
  "/review/podcast/review-1",
  "/podcast/downloads",
  "/podcast/favorites",
  "/podcast/playlists",
  "/podcast/playlist/list-1",
  "/audiobook",
  "/audiobook/book-1",
  "/comic",
  "/comic/comic-1",
  "/player/podcast/episode-1",
] as const;

describe("product journey Context catalog", () => {
  it("resolves every supported product route to a domain-owned surface", () => {
    expect(PRODUCT_CONTEXT_ROUTES).toHaveLength(PRODUCT_ROUTE_EXAMPLES.length);
    for (const pathname of PRODUCT_ROUTE_EXAMPLES) {
      const context = resolveProductJourneyContext(pathname);
      expect(context, pathname).not.toBeNull();
      expect(context?.domain, pathname).toBeTruthy();
      expect(context?.surface.kind, pathname).not.toBe("route");
      expect(context?.surface.focus?.type, pathname).toBe("journey");
    }
  });

  it("keeps only route-approved search fields", () => {
    const context = resolveProductJourneyContext(
      "/reading",
      "?source_id=book-1&sentence=8&access_token=secret&query=private",
    );
    expect(context?.surface.focus).toMatchObject({
      type: "journey",
      data: {
        search: {
          source_id: "book-1",
          sentence: "8",
        },
      },
    });
    expect(JSON.stringify(context)).not.toContain("secret");
    expect(JSON.stringify(context)).not.toContain("private");
  });

  it("extracts bounded resource references from dynamic routes", () => {
    const context = resolveProductJourneyContext("/player/audiobook/chapter-7");
    expect(context?.surface.resource).toEqual({
      type: "audiobook_chapter",
      id: "chapter-7",
    });
    expect(context?.surface.focus).toMatchObject({
      data: {
        params: {
          sourceType: "audiobook",
          contentId: "chapter-7",
        },
      },
    });
  });

  it("does not register internal, redirect, or unknown routes", () => {
    expect(resolveProductJourneyContext("/debug")).toBeNull();
    expect(resolveProductJourneyContext("/review-queue")).toBeNull();
    expect(resolveProductJourneyContext("/unknown")).toBeNull();
  });

  it("bounds route values and tolerates malformed path encoding", () => {
    expect(() => resolveProductJourneyContext("/pdf/%E0%A4%A")).not.toThrow();
    const context = resolveProductJourneyContext(
      "/reading",
      `?source_id=${"x".repeat(500)}`,
    );
    const focus = context?.surface.focus as
      | { data?: { search?: { source_id?: string } } }
      | undefined;
    expect(focus?.data?.search?.source_id).toHaveLength(256);
  });
});
