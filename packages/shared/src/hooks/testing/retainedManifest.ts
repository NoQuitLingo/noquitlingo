/** Mirrors the trusted backend local-manifest response, not a fabricated cache row. */
export function retainedManifestHeaders(sourceId: string, revision: string) {
  return {
    "Cache-Control": "private, max-age=0",
    "X-Lumora-Local-Retention": "v1",
    "X-Lumora-Content-Key": `visual-manifest/${encodeURIComponent(sourceId)}/v1`,
    "X-Lumora-Content-Revision": revision,
    ETag: `"${revision.slice(7)}"`,
  };
}
