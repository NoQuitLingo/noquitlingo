import { describe, expect, it, vi } from "vitest";
import type { PdfReaderSession } from "@lumoralingo/shared/pdf-reader";
import { bundledPdfFetch } from "./bundledPdfFetch";

const session: PdfReaderSession = {
  version: 1,
  id: "session-00000000000001",
  scope: '["https://native.test/library","profile-a"]',
  baseUrl: "https://native.test/library",
  sourceId: "pdf:book:0",
  displayUntil: 2_000_000_000_000,
};
const api = `${session.baseUrl}/api/content/`;
const revision = `sha256:${"a".repeat(64)}`;
const identity = { source_id: session.sourceId, document_revision: revision };
const asset = `${api}asset?${new URLSearchParams({ ...identity, path: "document" })}`;
const headers = { Authorization: "Bearer only-in-header" };

describe("packaged PDF network boundary", () => {
  it("forwards authenticated HEAD, ranges and revision-bound progress without cookies or redirects", async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response());
    const request = bundledPdfFetch(session, () => true, send);
    await request(asset, { method: "HEAD", headers });
    const range = { ...headers, Range: "bytes=600-699" };
    const signal = new AbortController().signal;
    await request(asset, { headers: range, signal, credentials: "include" });
    expect(send).toHaveBeenNthCalledWith(
      2,
      asset,
      expect.objectContaining({
        credentials: "omit",
        redirect: "error",
        mode: "same-origin",
        headers: range,
        signal,
      }),
    );
    await request(`${api}progress/sync`, {
      method: "POST",
      headers,
      body: JSON.stringify({ ...identity, source_type: "pdf" }),
    });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("denies wrong profiles, documents, URL credentials, redirects to unrelated APIs and retired sessions", async () => {
    const send = vi.fn<typeof fetch>();
    let active = true;
    const request = bundledPdfFetch(session, () => active, send);
    for (const url of [
      asset.replace("native.test", "web.test"),
      asset.replace("/library/", "/other/"),
      asset.replace("book", "other"),
      asset
        .replace("document&", "other&")
        .replace("path=document", "path=other"),
      `${asset}&source_id=pdf:other:0`,
      `${asset}&access_token=leak`,
      `${api}annotations?source_id=pdf:book:0`,
      `${session.baseUrl}/api/auth/me`,
    ])
      await expect(request(url, { headers })).rejects.toThrow();
    await expect(request(asset)).rejects.toThrow();
    await expect(
      request(`${api}progress/sync`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          ...identity,
          source_type: "pdf",
          source_id: "pdf:other:0",
        }),
      }),
    ).rejects.toThrow();
    active = false;
    await expect(request(asset, { headers })).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });
});
