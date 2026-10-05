import { afterEach, expect, it, vi } from "vitest";
import { audiobookApi } from "@lumoralingo/api";
import { LocalDataRuntime } from "../runtime";
import { createLocalSqliteFixture } from "../testing/sqliteFixture";
import { createCacheScope } from "../../clientCache/identity";
import {
  audiobookBookResource,
  audiobookTranscriptResource,
  projectAudiobookBook,
} from "./audio";
import { pageImageRetentionKey } from "../../clientCache/media/pageImageDescriptor";
const cleanups: Array<() => void> = [];
afterEach(() => {
  cleanups
    .splice(0)
    .reverse()
    .forEach((fn) => fn());
  vi.restoreAllMocks();
});
const book = (count = 230) => ({
  id: "rss-book",
  title: "Book",
  chapters: Array.from({ length: count }, (_, index) => ({
    track_id: `track-${index}`,
    track_index: index,
    display_order: index,
    title: `Chapter ${index}`,
    duration_seconds: 30,
    start_time_seconds: 0,
    end_time_seconds: null,
    file_size_bytes: 123,
    mime_type: "audio/mpeg",
    availability: "available" as const,
    transcript_status: "ready" as const,
    media_revision: "a".repeat(64),
    audio_url: "https://private.test/?token=secret",
  })),
});
it("publishes chapter pages atomically and restores every saved chapter after a failed refresh", async () => {
  const { storage, close } = await createLocalSqliteFixture();
  cleanups.push(close);
  const runtime = new LocalDataRuntime(async () => storage);
  runtime.setAvailable(false);
  cleanups.push(() => runtime.dispose());
  const scope = createCacheScope("https://audio.test", "a");
  runtime.setScope(scope);
  const resource = audiobookBookResource("rss-book"),
    context = await runtime.context();
  vi.spyOn(audiobookApi, "fetchBookDetails").mockResolvedValue(book());
  await resource.synchronize(context);
  expect((await resource.read(context)).data?.chapters).toHaveLength(230);
  vi.mocked(audiobookApi.fetchBookDetails).mockResolvedValue(book(231));
  let writes = 0;
  const failing = {
    ...context,
    commit: async (batch: Parameters<typeof context.commit>[0]) => {
      if (++writes === 2) throw new Error("disk-full");
      return context.commit(batch);
    },
  };
  await expect(resource.synchronize(failing)).rejects.toThrow("disk-full");
  runtime.setScope(null);
  runtime.setScope(scope);
  expect(
    (await resource.read(await runtime.context())).data?.chapters,
  ).toHaveLength(230);
  runtime.setScope(createCacheScope("https://audio.test", "b"));
  expect((await resource.read(await runtime.context())).data).toBeUndefined();
});
it("does not persist transport URLs in audiobook metadata", () => {
  const projected = projectAudiobookBook(book(1), "rss-book");
  expect(projected.chapters[0]).not.toHaveProperty("audio_url");
});
it("binds completed RSS transcript retention to both source and transcript revision", async () => {
  const source = "a".repeat(64),
    transcript = "b".repeat(64);
  const payload = {
    track_id: "track",
    status: "ready",
    source_revision: source,
    transcript_revision: transcript,
    segments: [{ start_time: 0, end_time: 1, text: "Saved" }],
    job: { token: "private" },
  };
  const request = vi.fn().mockResolvedValue(
    new Response(JSON.stringify(payload), {
      headers: {
        "X-Lumora-Local-Retention": "v1",
        "X-Lumora-Content-Key": "audiobook-transcript/rss-book%2Ftrack/v1",
        "X-Lumora-Content-Revision": `${source}:${transcript}`,
        ETag: `W/"${"c".repeat(64)}"`,
        "Cache-Control": "private, max-age=0",
      },
    }),
  );
  const resource = audiobookTranscriptResource(request, "rss-book", "track");
  const read = await resource.fetch({
    signal: new AbortController().signal,
    validators: {},
  });
  expect(read.status).toBe("modified");
  if (read.status === "modified") {
    expect(read.data.job).toBeNull();
    expect(read.retention?.revision).toBe(`${source}:${transcript}`);
  }
  expect(request.mock.calls[0][0]).toContain("retained_result=true");
});
it("page retention identity excludes credentials but requires an exact revision", () => {
  const uri = `https://pages.test/api/content/asset?source_id=pdf%3Abook%3A0&path=pages%2F1&document_revision=sha256:${"a".repeat(64)}&token=secret`;
  expect(pageImageRetentionKey(uri, "https://pages.test")).toBe(
    `page-image/pdf%3Abook%3A0/pages%2F1/sha256:${"a".repeat(64)}`,
  );
  expect(
    pageImageRetentionKey(
      uri.replace("document_revision=", "missing="),
      "https://pages.test",
    ),
  ).toBeUndefined();
});
