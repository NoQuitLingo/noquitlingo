import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  apiGetMock,
  apiPostMock,
  apiPutMock,
  authFetchMock,
  contentProgressAdapterMock,
  desktopBridgeMock,
  dictionaryApiMock,
  readingAdapterMock,
  readingApiMock,
  sharedStudyMock,
} = vi.hoisted(() => ({
  readingApiMock: { getArticlesWithStatus: vi.fn() },
  sharedStudyMock: {
    recordLearning: vi.fn(),
    recordReviewEvidence: vi.fn(),
    getProgress: vi.fn(),
    getStudyHighlights: vi.fn(),
  },
  apiGetMock: vi.fn(),
  apiPostMock: vi.fn(),
  apiPutMock: vi.fn(),
  authFetchMock: vi.fn(),
  contentProgressAdapterMock: {
    getProgress: vi.fn(),
    putProgress: vi.fn(),
    postActivity: vi.fn(),
  },
  desktopBridgeMock: {
    getDesktopLocalSentenceStudyHighlights: vi.fn(),
    getDesktopLocalSentenceStudyProgress: vi.fn(),
    isDesktopRuntime: vi.fn(),
    loadDesktopSettingsSnapshot: vi.fn(),
    recordDesktopLocalSentenceStudyLearning: vi.fn(),
    getDesktopRuntimeInfo: vi.fn(),
  },
  dictionaryApiMock: {
    lookupSources: vi.fn(),
  },
  readingAdapterMock: {
    getReadingBundle: vi.fn(),
    getReadingCatalog: vi.fn(),
    getReadingUnitsWithStatus: vi.fn(),
  },
}));

vi.mock("../../api/auth", () => ({
  authFetch: authFetchMock,
  apiGet: apiGetMock,
  apiPost: apiPostMock,
  apiPut: apiPutMock,
}));

vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
  sentenceStudyApi: sharedStudyMock,
  readingApi: readingApiMock,
}));

vi.mock("../../api/dictionary", () => ({
  dictionaryApi: dictionaryApiMock,
}));

vi.mock("../../utils/contentProgressAdapter", () => ({
  contentProgressAdapter: contentProgressAdapterMock,
}));

vi.mock("../../utils/readingContentAdapter", () => readingAdapterMock);

vi.mock("../../utils/desktopBridge", () => desktopBridgeMock);

import sentenceStudyApi, {
  getSentenceStudyItemId,
  getSentenceStudySourceType,
} from "./api";

describe("sentenceStudyApi content progress", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    desktopBridgeMock.isDesktopRuntime.mockReturnValue(false);
    desktopBridgeMock.loadDesktopSettingsSnapshot.mockResolvedValue({
      desktopRuntimeMode: "cloud",
    });
    desktopBridgeMock.getDesktopRuntimeInfo.mockResolvedValue({
      backendMode: "external",
      backendBaseUrl: "https://api.example.com",
    });
  });

  it("does not expose the retired article overview endpoint", () => {
    expect(sentenceStudyApi).not.toHaveProperty("getOverview");
  });

  it("infers source type and item id from source ids", () => {
    expect(getSentenceStudySourceType("plain_text:item-1:0")).toBe(
      "plain_text",
    );
    expect(getSentenceStudySourceType("epub:book:2")).toBe("epub");
    expect(getSentenceStudySourceType("book-without-prefix")).toBe("epub");
    expect(getSentenceStudyItemId("plain_text:item-1:0")).toBe("item-1");
    expect(getSentenceStudyItemId("book-without-prefix")).toBeNull();
  });

  it("gets shared content progress for the remote EPUB source", async () => {
    contentProgressAdapterMock.getProgress.mockResolvedValue({
      anchor: null,
      updated_at: null,
    });

    await sentenceStudyApi.getContentProgress("epub:book id:2");

    expect(contentProgressAdapterMock.getProgress).toHaveBeenCalledWith(
      "epub",
      "epub:book id:2",
      null,
    );
  });

  it("writes current sentence anchors to remote shared content progress", async () => {
    contentProgressAdapterMock.putProgress.mockResolvedValue({});

    await sentenceStudyApi.putContentProgress("epub:book:2", 7);

    expect(contentProgressAdapterMock.putProgress).toHaveBeenCalledWith(
      {
        source_type: "epub",
        source_id: "epub:book:2",
        anchor: { kind: "sentence", index: 7 },
      },
      null,
    );
  });

  it("posts remote sentence study activity deltas", async () => {
    contentProgressAdapterMock.postActivity.mockResolvedValue({ status: "ok" });

    await sentenceStudyApi.postContentActivity("epub:book:2", "2026-04-30", 30);

    expect(contentProgressAdapterMock.postActivity).toHaveBeenCalledWith(
      {
        source_type: "epub",
        source_id: "epub:book:2",
        mode: "sentence_study",
        local_date: "2026-04-30",
        active_seconds_delta: 30,
      },
      null,
    );
  });

  it("uses the retained unit owner without switching to lightweight Reading mode", async () => {
    const units = { units: [{ source_id: "epub:book:2" }] };
    readingApiMock.getArticlesWithStatus.mockResolvedValue(units);

    await expect(sentenceStudyApi.getArticles("book")).resolves.toBe(units);

    expect(readingApiMock.getArticlesWithStatus).toHaveBeenCalledWith("book", {
      mode: "sentence_study",
    });
    expect(apiGetMock).not.toHaveBeenCalled();
  });

  it("uses desktop-local content and progress adapters in Local-Only mode", async () => {
    const settings = { desktopRuntimeMode: "local-only" as const };
    desktopBridgeMock.isDesktopRuntime.mockReturnValue(true);
    desktopBridgeMock.loadDesktopSettingsSnapshot.mockResolvedValue(settings);
    desktopBridgeMock.getDesktopRuntimeInfo.mockResolvedValue({
      backendMode: "sidecar",
      backendBaseUrl: "http://127.0.0.1:8000",
    });
    readingAdapterMock.getReadingCatalog.mockResolvedValueOnce({ items: [] });
    readingAdapterMock.getReadingUnitsWithStatus.mockResolvedValueOnce({
      units: [{ source_id: "plain_text:item-1:0" }],
    });
    readingAdapterMock.getReadingBundle.mockResolvedValueOnce({
      id: "plain_text:item-1:0",
      source_type: "plain_text",
      blocks: [],
    });
    contentProgressAdapterMock.getProgress.mockResolvedValueOnce({
      source_type: "plain_text",
      source_id: "plain_text:item-1:0",
      anchor: null,
      updated_at: null,
    });
    contentProgressAdapterMock.putProgress.mockResolvedValueOnce({
      source_type: "plain_text",
      source_id: "plain_text:item-1:0",
      anchor: { kind: "sentence", index: 2 },
      updated_at: "2026-07-02T00:00:00.000Z",
    });
    contentProgressAdapterMock.postActivity.mockResolvedValueOnce({
      status: "ok",
    });

    await sentenceStudyApi.getBooks();
    await sentenceStudyApi.getArticles("item-1");
    await sentenceStudyApi.getArticle("plain_text:item-1:0");
    await sentenceStudyApi.getContentProgress("plain_text:item-1:0");
    await sentenceStudyApi.putContentProgress("plain_text:item-1:0", 2);
    await sentenceStudyApi.postContentActivity(
      "plain_text:item-1:0",
      "2026-07-02",
      45,
    );

    expect(readingAdapterMock.getReadingCatalog).toHaveBeenCalledWith(settings);
    expect(readingAdapterMock.getReadingUnitsWithStatus).toHaveBeenCalledWith(
      "item-1",
      undefined,
      settings,
    );
    expect(readingAdapterMock.getReadingBundle).toHaveBeenCalledWith(
      "plain_text:item-1:0",
      { includeSentences: true },
      settings,
    );
    expect(contentProgressAdapterMock.getProgress).toHaveBeenCalledWith(
      "plain_text",
      "plain_text:item-1:0",
      settings,
    );
    expect(contentProgressAdapterMock.putProgress).toHaveBeenCalledWith(
      {
        source_type: "plain_text",
        source_id: "plain_text:item-1:0",
        anchor: { kind: "sentence", index: 2 },
      },
      settings,
    );
    expect(contentProgressAdapterMock.postActivity).toHaveBeenCalledWith(
      {
        source_type: "plain_text",
        source_id: "plain_text:item-1:0",
        mode: "sentence_study",
        local_date: "2026-07-02",
        active_seconds_delta: 45,
      },
      settings,
    );
    expect(apiGetMock).not.toHaveBeenCalled();
  });

  it("delegates Local-Only learning and highlights to the shared scoped owner", async () => {
    const settings = { desktopRuntimeMode: "local-only" as const };
    desktopBridgeMock.isDesktopRuntime.mockReturnValue(true);
    desktopBridgeMock.loadDesktopSettingsSnapshot.mockResolvedValue(settings);
    sharedStudyMock.recordLearning.mockResolvedValue({
      status: "recorded",
      source_id: "plain_text:item-1:0",
      sentence_index: 0,
    });
    sharedStudyMock.getProgress.mockResolvedValueOnce({
      studied_count: 1,
      clear_count: 0,
      unclear_count: 1,
      current_index: 1,
    });
    sharedStudyMock.getStudyHighlights.mockResolvedValueOnce({
      word_clicks: ["offline"],
      phrase_clicks: ["works offline"],
      unclear_sentences: [{ sentence_index: 0, unclear_choice: "meaning" }],
      studied_count: 1,
      clear_count: 0,
      unclear_count: 1,
      is_complete: true,
    });

    const record = {
      source_id: "plain_text:item-1:0",
      source_type: "plain_text",
      content_revision: "revision-1",
      sentence_index: 0,
      sentence_text: "Works offline.",
      initial_response: "unclear",
      word_clicks: ["offline"],
      phrase_clicks: ["works offline"],
    };
    await sentenceStudyApi.recordLearning(record);
    await sentenceStudyApi.getProgress("plain_text:item-1:0");
    await sentenceStudyApi.getStudyHighlights("plain_text:item-1:0", 1);

    expect(sharedStudyMock.recordLearning).toHaveBeenCalledWith(record);
    expect(sharedStudyMock.getProgress).toHaveBeenCalledWith(
      "plain_text:item-1:0",
    );
    expect(sharedStudyMock.getStudyHighlights).toHaveBeenCalledWith(
      "plain_text:item-1:0",
      1,
    );
    expect(apiPostMock).not.toHaveBeenCalled();
  });

  it("does not turn a failed live summary into an empty result", async () => {
    const signal = new AbortController().signal;
    const failure = { status: 403 };
    sharedStudyMock.getStudyHighlights.mockRejectedValueOnce(failure);
    await expect(
      sentenceStudyApi.getStudyHighlights("plain_text:item-1:0", 1, { signal }),
    ).rejects.toBe(failure);
    expect(sharedStudyMock.getStudyHighlights).toHaveBeenCalledWith(
      "plain_text:item-1:0",
      1,
      { signal },
    );
  });

  it("fetches dictionary entries through the web dictionary API", async () => {
    dictionaryApiMock.lookupSources.mockResolvedValueOnce({
      word: "offline",
      found: true,
      results: [
        { source_id: "empty", word: "offline", found: false, entry: null },
        {
          source_id: "local_demo",
          word: "offline",
          found: true,
          entry: { headword: "offline" },
        },
      ],
    });

    await expect(sentenceStudyApi.getDictionary("offline")).resolves.toEqual({
      source_id: "local_demo",
      word: "offline",
      found: true,
      entry: { headword: "offline" },
    });

    expect(dictionaryApiMock.lookupSources).toHaveBeenCalledWith("offline");
  });

  it("calls active backend AI and collocation endpoints in Local-Only mode", async () => {
    const settings = { desktopRuntimeMode: "local-only" as const };
    desktopBridgeMock.isDesktopRuntime.mockReturnValue(true);
    desktopBridgeMock.loadDesktopSettingsSnapshot.mockResolvedValue(settings);
    authFetchMock.mockResolvedValue(
      new Response('data: {"type":"done"}\n\n', {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    );
    apiPostMock.mockResolvedValueOnce({ simplified: "One clear sentence." });
    apiPostMock.mockResolvedValueOnce({
      collocations: [{ text: "one sentence" }],
    });

    const simplified = await sentenceStudyApi.simplify({
      sentence: "One sentence.",
    });
    const simplifyStream = await sentenceStudyApi.simplifyStreaming({
      sentence: "One sentence.",
      stage: 2,
    });
    const collocations =
      await sentenceStudyApi.detectCollocations("One sentence.");
    const explanation = await sentenceStudyApi.streamExplainWord({
      word: "one",
      sentence: "One sentence.",
    });

    expect(simplified).toEqual({ simplified: "One clear sentence." });
    expect(simplifyStream.headers.get("content-type")).toContain(
      "text/event-stream",
    );
    expect(explanation.ok).toBe(true);
    expect(collocations).toEqual({ collocations: [{ text: "one sentence" }] });
    expect(apiPostMock).toHaveBeenCalledWith("/api/sentence-study/simplify", {
      sentence: "One sentence.",
    });
    expect(apiPostMock).toHaveBeenCalledWith(
      "/api/sentence-study/detect-collocations",
      { sentence: "One sentence." },
    );
    expect(authFetchMock).toHaveBeenCalledWith(
      "/api/sentence-study/simplify",
      expect.objectContaining({ method: "POST" }),
    );
    expect(authFetchMock).toHaveBeenCalledWith(
      "/api/sentence-study/explain-word",
      expect.objectContaining({ method: "POST" }),
    );
  });
});
