import assert from "node:assert/strict";

export const currentActivityFixture = Object.freeze({
  user: {
    id: "desktop-activity-user",
    email: "activity-fixture@example.invalid",
    username: "activity-fixture",
    role: "user",
    is_active: true,
    created_at: "2026-08-26T00:00:00.000Z",
  },
  reading: {
    itemId: "context-demo",
    sourceId: "epub:context-demo:0",
    title: "Current Activity Reading Fixture",
    sentences: [
      "The learner noticed a subtle phrase in the paragraph.",
      "That phrase became useful context for review.",
      "A final sentence keeps the journey safely bounded.",
    ],
  },
  review: {
    itemId: 7101,
    transitionId: 8101,
    sentence: "The learner noticed a subtle phrase in the paragraph.",
    highlight: "subtle",
    readingItemId: 7201,
    readingSessionId: 8201,
    podcastItemId: 7301,
    podcastSessionId: 8301,
  },
  podcast: {
    episodeId: "42",
    secondEpisodeId: "43",
    feedId: "70",
    playlistId: "fixture-playlist",
    title: "Current Activity Podcast Fixture",
    secondTitle: "Current Activity Podcast Follow-up",
  },
  audiobook: {
    id: "context-audiobook",
    title: "Current Activity Audiobook Fixture",
  },
  comic: {
    id: "context-comic",
    sourceId: "comic:context-comic:0",
    title: "Current Activity Comic Fixture",
  },
  pdf: {
    id: "context-pdf",
    sourceId: "pdf:context-pdf:0",
    title: "Current Activity PDF Fixture",
  },
});

const FIXED_AT = "2026-08-26T00:00:00.000Z";
const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const FIXTURE_PAGE_SVG = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1400" viewBox="0 0 1000 1400">
    <rect width="1000" height="1400" fill="#f8fafc" />
    <rect x="100" y="150" width="700" height="180" rx="24" fill="#e2e8f0" />
    <text x="140" y="245" font-family="sans-serif" font-size="52" fill="#0f172a">Context clues matter</text>
  </svg>`,
);

function buildFixturePdf() {
  const content = "BT /F1 48 Tf 90 640 Td (Context clues matter) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let document = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(document));
    document += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(document);
  document += `xref\n0 ${objects.length + 1}\n`;
  document += "0000000000 65535 f \n";
  offsets.slice(1).forEach((offset) => {
    document += `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  document +=
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n` +
    `startxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(document);
}

const FIXTURE_PDF = buildFixturePdf();

function json(body, status = 200) {
  return { kind: "json", status, body };
}

function sse(chunks = ["A short, deterministic explanation."], stage = 1) {
  const body = [
    ...chunks.map(
      (content) => `data: ${JSON.stringify({ type: "chunk", content })}\n\n`,
    ),
    `data: ${JSON.stringify({
      type: "image_check",
      suitable: true,
      image_prompt: "A bounded Current Activity fixture illustration.",
    })}\n\n`,
    `data: ${JSON.stringify({ type: "done", stage })}\n\n`,
  ].join("");
  return { kind: "sse", status: 200, body };
}

function contextualFollowUpSse() {
  const body = [
    `data: ${JSON.stringify({
      type: "chunk",
      content: "A bounded contextual follow-up answer.",
    })}\n\n`,
    `data: ${JSON.stringify({ type: "done" })}\n\n`,
  ].join("");
  return { kind: "sse", status: 200, body };
}

function binary(body, contentType) {
  return { kind: "binary", status: 200, body, contentType };
}

function empty(status = 204, contentType = "application/octet-stream") {
  return { kind: "empty", status, contentType };
}

function requestBody(input) {
  return input && typeof input === "object" ? input : {};
}

function fixtureReadingBundle() {
  const reading = currentActivityFixture.reading;
  return {
    id: reading.sourceId,
    source_type: "epub",
    title: reading.title,
    sentence_count: reading.sentences.length,
    full_text: reading.sentences.join(" "),
    metadata: {
      filename: "current-activity.epub",
      source_item_id: reading.itemId,
      content_profile: "prose",
      progress_unit: "sentence",
      capabilities: { supports_sentence_study: true },
      toc: [],
    },
    blocks: [
      {
        type: "paragraph",
        text: reading.sentences.join(" "),
        sentences: reading.sentences,
      },
    ],
    highlights: [],
    study_highlights: [],
    unclear_sentences: [{ sentence_index: 0, unclear_choice: "meaning" }],
  };
}

function fixturePlayerBundle(sourceType, contentId) {
  if (sourceType === "podcast") {
    return {
      id: contentId,
      source_type: "podcast",
      title: currentActivityFixture.podcast.title,
      audio_url: `/api/podcast/episode/${contentId}/audio`,
      blocks: [
        {
          type: "audio_segment",
          text: "Context audio opens with a useful sentence.",
          sentences: ["Context audio opens with a useful sentence."],
          start_time: 0,
          end_time: 4,
        },
        {
          type: "audio_segment",
          text: "The transcript keeps nearby material available.",
          sentences: ["The transcript keeps nearby material available."],
          start_time: 4,
          end_time: 8,
        },
        {
          type: "audio_segment",
          text: "A later line remains bounded in the activity payload.",
          sentences: ["A later line remains bounded in the activity payload."],
          start_time: 8,
          end_time: 12,
        },
      ],
      metadata: {
        episode_id: Number(contentId),
        feed_id: Number(currentActivityFixture.podcast.feedId),
        feed_title: "Current Activity Feed",
        duration_seconds: 12,
        position_seconds: 0,
        is_finished: false,
      },
    };
  }

  return {
    id: contentId,
    source_type: "audiobook",
    title: currentActivityFixture.audiobook.title,
    audio_url: `/api/content/audiobook/${contentId}/audio`,
    blocks: [
      {
        type: "audio_segment",
        text: "Audiobook context begins with a timeline sentence.",
        sentences: ["Audiobook context begins with a timeline sentence."],
        start_time: 0,
        end_time: 5,
      },
      {
        type: "audio_segment",
        text: "A second chapter line remains nearby.",
        sentences: ["A second chapter line remains nearby."],
        start_time: 5,
        end_time: 11,
      },
    ],
    metadata: {
      duration_seconds: 11,
      current_position: 0,
      track_index: 0,
    },
  };
}

function fixtureOcr(sourceId) {
  return {
    status: "ready",
    source_id: sourceId,
    result: {
      source_id: sourceId,
      target: { kind: "page", id: "0", index: 0, label: "Page 1" },
      status: "ready",
      image_width: 1000,
      image_height: 1400,
      coordinate_space: "original_image_pixels",
      coordinate_unit: "pixel",
      geometry_backprojected: true,
      regions: [
        {
          id: "fixture-region-1",
          text: "Context clues matter",
          reading_order: 0,
          bbox: { x: 120, y: 180, width: 520, height: 100 },
          confidence: 0.99,
          recognition_confidence: 0.99,
          geometry_quality: "provider",
          geometry_source: "line_detector",
        },
      ],
    },
  };
}

function fixtureReviewQueue() {
  const fixture = currentActivityFixture;
  return {
    items: [
      {
        id: fixture.review.itemId,
        source_id: fixture.reading.sourceId,
        source_type: "epub",
        sentence_index: 0,
        sentence_text: fixture.review.sentence,
        source_title: fixture.reading.title,
        chapter_title: "Fixture chapter",
        highlighted_items: [fixture.review.highlight],
        difficulty_type: "vocabulary",
        due_at: FIXED_AT,
        enrolled_at: FIXED_AT,
        is_first_review: true,
      },
      {
        id: fixture.review.itemId + 1,
        source_id: fixture.reading.sourceId,
        source_type: "epub",
        sentence_index: 1,
        sentence_text: fixture.reading.sentences[1],
        source_title: fixture.reading.title,
        chapter_title: "Fixture chapter",
        highlighted_items: [],
        difficulty_type: "meaning",
        due_at: FIXED_AT,
        enrolled_at: FIXED_AT,
        is_first_review: true,
      },
    ],
    count: 2,
  };
}

function fixtureReviewTransition(body, correction = false) {
  const action = String(requestBody(body).action || "remembered");
  const rating =
    action === "forgot" ? "Again" : action === "easy" ? "Easy" : "Good";
  return {
    item_id: Number(
      requestBody(body).item_id || currentActivityFixture.review.itemId,
    ),
    transition_id: Number(
      requestBody(body).transition_id ||
        currentActivityFixture.review.transitionId,
    ),
    action,
    rating,
    answered_at: FIXED_AT,
    next_due_at: "2026-08-27T00:00:00.000Z",
    corrected_at: correction ? "2026-08-26T00:00:05.000Z" : null,
  };
}

function commonResponse(method, url) {
  switch (url.pathname) {
    case "/api/auth/me":
      return json(currentActivityFixture.user);
    case "/api/auth/registration-status":
      return json({ registration_allowed: true });
    case "/api/settings/preferences":
      return json({
        revision: 0,
        preferences: { autoPronounce: false },
        field_updated_at: {},
        updated_at: null,
      });
    case "/api/logs":
      return empty();
    case "/api/settings/wordbooks":
      return json({ items: [] });
    case "/api/settings/wordbooks/active-entries":
      return json({ words: [] });
    case "/api/dictionary/local-imports/capabilities":
      return json({
        enabled: false,
        available: false,
        mode: "server-side",
        profile: "fixture",
        reason_code: "fixture_disabled",
        message: "Disabled in the deterministic fixture.",
        allowed_roots_configured: false,
        allowed_roots: [],
        root_statuses: [],
        can_scan_server_paths: false,
        can_build_runtime_artifacts: false,
        artifact_dir: "",
        output_root: "",
        work_dir: "",
        output_root_writable: false,
        work_dir_writable: false,
        max_concurrent_jobs: 0,
      });
    case "/api/desktop-local/runtime":
      return json({ content_root: "" });
    case "/api/learning/highlight-state":
      return json({
        schema_version: 2,
        revision: `v2:sha256:${"0".repeat(64)}`,
        generated_at: FIXED_AT,
        wordbook: { words: [], phrases: [] },
        unfamiliar: { words: [], phrases: [] },
        mastered: { words: [], phrases: [] },
      });
    case "/api/vocabulary/unfamiliar-items":
      return json({ items: [], total: 0, limit: 500, offset: 0 });
    case "/api/vocabulary/contexts":
      return json({ contexts: [] });
    case "/api/vocabulary/usages":
      return json([]);
    case "/api/vocabulary/logs":
      return json([]);
    case "/api/analytics/events/batch":
      return json({ accepted: 1, deduped: 0, rejected: 0, errors: [] });
    case "/api/content/continue":
      return json({ items: [] });
    case "/api/content/local-source-library":
      return json({ schema_version: "1.0", sources: [] });
    case "/api/content/source-summary":
      return json({
        collections: {
          reading: { count: 1, previews: [] },
          podcast: { count: 1, previews: [] },
          audiobook: { count: 1, previews: [] },
          "visual-reading": { count: 1, previews: [] },
        },
      });
    case "/api/practice/today":
      return json({ day: { session_count: 0 }, active_session: null });
    case "/api/performance":
      return json({
        study_time: { total_minutes: 0, breakdown: {} },
        reading_stats: { total_words: 0, articles_count: 0 },
      });
    case "/api/performance/study-time":
      return json({ daily: [], podcast_channels: [] });
    case "/api/sentence-study/profile":
      return json({
        unclear_count: 0,
        vocab_gap_count: 0,
        grammar_gap_count: 0,
        collocation_gap_count: 0,
        total_sentences_studied: 0,
        clear_count: 0,
        clear_rate: 0,
      });
    case "/api/speech-synthesis":
      return binary(Buffer.alloc(0), "audio/mpeg");
    default:
      break;
  }

  if (url.pathname.startsWith("/api/content/asset")) {
    if (url.searchParams.get("path") === "document.pdf") {
      return binary(FIXTURE_PDF, "application/pdf");
    }
    return binary(FIXTURE_PAGE_SVG, "image/svg+xml");
  }
  if (url.pathname.startsWith("/api/content/cover")) {
    return binary(ONE_PIXEL_PNG, "image/png");
  }
  if (
    url.pathname.startsWith("/api/podcast/episode/") &&
    url.pathname.endsWith("/audio")
  ) {
    return binary(Buffer.alloc(0), "audio/mpeg");
  }
  if (
    url.pathname.startsWith("/api/content/audiobook/") &&
    url.pathname.endsWith("/audio")
  ) {
    return binary(Buffer.alloc(0), "audio/mpeg");
  }
  if (method === "OPTIONS") return empty();
  return null;
}

function readingResponse(method, url, body) {
  const fixture = currentActivityFixture;
  switch (url.pathname) {
    case "/api/content/catalog/epub":
      return json({
        items: [
          {
            id: fixture.reading.itemId,
            filename: "current-activity.epub",
            title: fixture.reading.title,
            size_bytes: 1000,
          },
        ],
      });
    case "/api/content/units/epub":
      return json({
        units: [
          {
            id: fixture.reading.sourceId,
            source_id: fixture.reading.sourceId,
            title: "Fixture chapter",
            sentence_count: fixture.reading.sentences.length,
            status: "not_started",
          },
        ],
      });
    case "/api/content/bundle": {
      const sourceId = url.searchParams.get("source_id") || "";
      if (sourceId === fixture.reading.sourceId)
        return json(fixtureReadingBundle());
      if (sourceId === fixture.comic.sourceId) {
        return json({
          id: sourceId,
          source_type: "comic",
          title: fixture.comic.title,
          blocks: [
            {
              type: "image_page",
              page_index: 0,
              image_path: "pages/0",
              image_width: 1000,
              image_height: 1400,
              alt: "Fixture comic page",
            },
          ],
          metadata: {
            page_count: 1,
            page_refs: [
              { index: 0, asset_path: "pages/0", width: 1000, height: 1400 },
            ],
          },
        });
      }
      if (sourceId === fixture.pdf.sourceId) {
        return json({
          id: sourceId,
          source_type: "pdf",
          title: fixture.pdf.title,
          blocks: [
            {
              type: "image_page",
              page_index: 0,
              image_path: "pages/0",
              image_width: 1000,
              image_height: 1400,
              alt: "Fixture PDF page",
            },
          ],
          metadata: {
            page_count: 1,
            page_refs: [
              { index: 0, asset_path: "pages/0", width: 1000, height: 1400 },
            ],
            document_asset_path: "document.pdf",
            capabilities: { pdf_text_layer: { available: true } },
            text_layer: {
              pages: [
                {
                  page_index: 0,
                  coordinate_space: { width: 1000, height: 1400 },
                  spans: [
                    {
                      id: "pdf-span-1",
                      text: "Context clues matter",
                      reading_order: 0,
                      bbox: { x: 120, y: 180, width: 520, height: 100 },
                      tokens: [
                        {
                          id: "pdf-token-context",
                          text: "Context",
                          normalized: "context",
                          bbox: { x: 120, y: 180, width: 180, height: 100 },
                        },
                        {
                          id: "pdf-token-clues",
                          text: "clues",
                          normalized: "clues",
                          bbox: { x: 310, y: 180, width: 130, height: 100 },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          },
        });
      }
      return null;
    }
    case "/api/content/progress": {
      const sourceId =
        url.searchParams.get("source_id") ||
        String(requestBody(body).source_id || fixture.reading.sourceId);
      const sourceType =
        url.searchParams.get("source_type") ||
        String(requestBody(body).source_type || "epub");
      const anchor = requestBody(body).anchor || {
        kind: sourceType === "epub" ? "sentence" : "page",
        index: 0,
      };
      return json({
        source_type: sourceType,
        source_id: sourceId,
        anchor,
        updated_at: FIXED_AT,
        is_completed: false,
      });
    }
    case "/api/content/activity":
      return json({ status: "ok" });
    case "/api/vocabulary/log":
      return json({ id: 9101 });
    case "/api/review/create":
      return json({ id: 9102, due_at: FIXED_AT });
    case "/api/vocabulary/mastery":
      return json({
        canonical_text: String(
          requestBody(body).text || "context",
        ).toLowerCase(),
        item_type: "word",
        mastered: Boolean(requestBody(body).mastered),
      });
    case "/api/generated-images/generate":
      return json({
        image_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      });
    case "/api/sentence-study/detect-collocations":
      return json({ collocations: [] });
    case "/api/sentence-study/detect-collocations-batch":
      return json({
        results: Object.fromEntries(
          (Array.isArray(requestBody(body).sentences)
            ? requestBody(body).sentences
            : []
          ).map((sentence) => [String(sentence), []]),
        ),
      });
    case "/api/sentence-study/prefetch-collocations":
      return json({});
    case "/api/sentence-study/last-session":
      return json(null);
    case "/api/sentence-study/review-evidence":
      return json({ accepted: true });
    case "/api/sentence-study/record":
      return json({ accepted: true });
    case "/api/sentence-study/simplify":
      return sse(
        undefined,
        Number(requestBody(body).stage) > 0
          ? Number(requestBody(body).stage)
          : 1,
      );
    case "/api/sentence-study/explain-word":
      return sse();
    case "/api/contextual-lookup/follow-up":
      return contextualFollowUpSse();
    case "/api/dictionary/sources":
      return json({
        items: [
          {
            source_id: "free_ecdict",
            display_name: "Fixture Dictionary",
            kind: "free",
            status: "ready",
            capabilities: ["entry"],
            license: { redistributable: true },
          },
        ],
      });
    default:
      break;
  }

  if (url.pathname.startsWith("/api/dictionary/sources/lookup/")) {
    const term = decodeURIComponent(url.pathname.split("/").pop() || "context");
    return json({
      results: [
        {
          source_id: "free_ecdict",
          found: true,
          entry: {
            word: term,
            definitions: [`A deterministic definition for ${term}.`],
            related_terms:
              term.toLowerCase() === "subtle"
                ? [{ term: "nuanced", relation: "related" }]
                : [],
          },
        },
      ],
    });
  }
  if (
    url.pathname.startsWith("/api/sentence-study/") &&
    url.pathname.endsWith("/progress")
  ) {
    return json({
      studied_count: 0,
      current_index: 0,
      clear_count: 0,
      unclear_count: 0,
    });
  }
  if (
    url.pathname.startsWith("/api/sentence-study/") &&
    url.pathname.includes("/study-highlights")
  ) {
    return json({
      word_clicks: [],
      phrase_clicks: [],
      studied_count: 0,
      clear_count: 0,
      unclear_count: 0,
      is_complete: false,
    });
  }
  return null;
}

function reviewResponse(method, url, body) {
  const fixture = currentActivityFixture;
  switch (url.pathname) {
    case "/api/review/queue":
    case "/api/review/random":
      return json(fixtureReviewQueue());
    case "/api/review/stats":
      return json({ total_items: 2, due_items: 2, total_reviews: 0 });
    case "/api/review/complete":
      return json(fixtureReviewTransition(body, false));
    case "/api/review/correct":
      return json(fixtureReviewTransition(body, true));
    case "/api/reading-review/queue":
      return json({
        due_count: 1,
        total_count: 1,
        items: [
          {
            id: fixture.review.readingItemId,
            unit_source_id: fixture.reading.sourceId,
            title: fixture.reading.title,
            subtitle: "Fixture chapter",
            due_at: FIXED_AT,
            metadata: { source_title: fixture.reading.title },
          },
        ],
      });
    case "/api/content-review/queue":
    case "/api/content-review/podcast/queue":
      return json({
        due_count: 1,
        total_count: 1,
        items: [
          {
            id: fixture.review.podcastItemId,
            content_scope_id: fixture.podcast.episodeId,
            title: fixture.podcast.title,
            subtitle: "Current Activity Feed",
            current_stage: 1,
            next_due_at: FIXED_AT,
            metadata_json: {
              episode_id: Number(fixture.podcast.episodeId),
              source_title: "Current Activity Feed",
            },
          },
        ],
      });
    default:
      break;
  }

  if (url.pathname.startsWith("/api/review/context/")) {
    return json({
      previous_sentence: "A previous fixture sentence.",
      target_sentence: fixture.review.sentence,
      next_sentence: fixture.reading.sentences[1],
      source_title: fixture.reading.title,
      chapter_title: "Fixture chapter",
    });
  }
  if (
    url.pathname ===
    `/api/reading-review/items/${fixture.review.readingItemId}/sessions`
  ) {
    return json({
      session_id: fixture.review.readingSessionId,
      item: {
        id: fixture.review.readingItemId,
        source_type: "epub",
        unit_source_id: fixture.reading.sourceId,
      },
      signals: [],
      review_targets: [],
      highlight_sentence_indexes: [0],
      progress: { sentence_index: 0 },
    });
  }
  if (
    url.pathname.startsWith(
      `/api/reading-review/sessions/${fixture.review.readingSessionId}`,
    )
  ) {
    return json({
      accepted: true,
      completed: url.pathname.endsWith("/complete"),
    });
  }
  if (
    url.pathname === `/api/content-review/items/${fixture.review.podcastItemId}`
  ) {
    return json({
      id: fixture.review.podcastItemId,
      title: fixture.podcast.title,
      content_scope_id: fixture.podcast.episodeId,
      metadata_json: { episode_id: Number(fixture.podcast.episodeId) },
    });
  }
  if (
    url.pathname ===
    `/api/content-review/items/${fixture.review.podcastItemId}/signals`
  ) {
    return json([
      {
        id: 1,
        signal_key: "podcast:42:0",
        sentence_text: "Context audio opens with a useful sentence.",
        sentence_index: 0,
        review_fail_count: 0,
        start_time_seconds: 0,
        end_time_seconds: 4,
      },
      {
        id: 2,
        signal_key: "podcast:42:1",
        sentence_text: "The transcript keeps nearby material available.",
        sentence_index: 1,
        review_fail_count: 0,
        start_time_seconds: 4,
        end_time_seconds: 8,
      },
    ]);
  }
  if (
    url.pathname ===
    `/api/content-review/items/${fixture.review.podcastItemId}/sessions`
  ) {
    return json({
      review_session_id: fixture.review.podcastSessionId,
      progress_state: null,
    });
  }
  if (
    url.pathname.startsWith(
      `/api/content-review/items/${fixture.review.podcastItemId}/sessions/`,
    ) ||
    url.pathname ===
      `/api/content-review/items/${fixture.review.podcastItemId}/complete` ||
    url.pathname ===
      `/api/content-review/items/${fixture.review.podcastItemId}/abandon`
  ) {
    return json({ accepted: true });
  }
  return null;
}

function mediaResponse(method, url, body) {
  const fixture = currentActivityFixture;
  const podcastPlayer = `/api/content/player/podcast/${fixture.podcast.episodeId}`;
  const audiobookPlayer = `/api/content/player/audiobook/${fixture.audiobook.id}`;
  switch (url.pathname) {
    case "/api/content/audiobook/":
      return json([
        {
          id: fixture.audiobook.id,
          title: fixture.audiobook.title,
          author: "Fixture Author",
          track_count: 1,
          transcript_status: "completed",
        },
      ]);
    case podcastPlayer:
      return json(fixturePlayerBundle("podcast", fixture.podcast.episodeId));
    case audiobookPlayer:
      return json(fixturePlayerBundle("audiobook", fixture.audiobook.id));
    case `/api/content/audiobook/${fixture.audiobook.id}`:
      return json({
        id: `audiobook:${fixture.audiobook.id}:0`,
        source_type: "audiobook",
        title: fixture.audiobook.title,
        audio_url: `/api/content/audiobook/${fixture.audiobook.id}/audio`,
        blocks: fixturePlayerBundle("audiobook", fixture.audiobook.id).blocks,
        metadata: {
          tracks: [{ index: 0, title: "Chapter 1" }],
          track_count: 1,
        },
      });
    case `/api/content/audiobook/${fixture.audiobook.id}/progress`:
      return json({
        track_index: 0,
        position_seconds: 0,
        duration_seconds: 11,
        is_finished: false,
        last_mode: "timeline",
      });
    case `/api/podcast/episode/${fixture.podcast.episodeId}/position`:
      return json({
        position_seconds: 0,
        progress_percent: 0,
        is_finished: false,
      });
    case "/api/podcast/categories":
    case "/api/podcast/trending":
      return json([]);
    case "/api/podcast/favorites/ids":
      return json({ episode_ids: [] });
    case "/api/podcast/transcription-jobs/batch":
      return json({ jobs: {} });
    case "/api/podcast/feeds":
      return json([
        {
          id: Number(fixture.podcast.feedId),
          title: "Current Activity Feed",
          author: "Fixture Team",
          episode_count: 1,
        },
      ]);
    case "/api/podcast/recently-played":
      return json([
        {
          episode: {
            id: Number(fixture.podcast.episodeId),
            title: fixture.podcast.title,
            audio_url: `/api/podcast/episode/${fixture.podcast.episodeId}/audio`,
            duration_seconds: 120,
            position_seconds: 12,
            progress_percent: 10,
            is_finished: false,
          },
          feed: {
            id: Number(fixture.podcast.feedId),
            title: "Current Activity Feed",
          },
          last_played_at: FIXED_AT,
        },
      ]);
    case "/api/podcast/session/start-v2":
      return json({
        session_id: 9001,
        session_token: "fixture-session-token",
        tracking_version: 2,
        started_at: FIXED_AT,
      });
    case "/api/podcast/session/ingest-v2":
    case "/api/podcast/session/end-v2":
      return json({
        accepted: true,
        applied_delta_seconds: 0,
        server_total_active_seconds: 0,
        last_seq: 1,
      });
    case "/api/podcast/favorites":
      return json([]);
    case "/api/podcast/playlists":
      if (method === "POST") {
        return json({
          id: fixture.podcast.playlistId,
          name: requestBody(body).name || "Fixture playlist",
          is_default: false,
          created_at: FIXED_AT,
          updated_at: FIXED_AT,
          items: [],
        });
      }
      return json([
        {
          id: fixture.podcast.playlistId,
          name: "Fixture playlist",
          is_default: false,
          created_at: FIXED_AT,
          updated_at: FIXED_AT,
          items: [],
        },
      ]);
    case `/api/podcast/playlists/${fixture.podcast.playlistId}`:
      return json({
        id: fixture.podcast.playlistId,
        name:
          method === "PATCH"
            ? requestBody(body).name || "Fixture playlist"
            : "Fixture playlist",
        is_default: false,
        created_at: FIXED_AT,
        updated_at: FIXED_AT,
        items: [
          {
            episode_id: Number(fixture.podcast.episodeId),
            added_at: FIXED_AT,
          },
          {
            episode_id: Number(fixture.podcast.secondEpisodeId),
            added_at: FIXED_AT,
          },
        ],
      });
    default:
      break;
  }

  if (url.pathname === "/api/content/annotations") {
    if (method === "GET") return json({ items: [] });
    return json({ id: 1, ...requestBody(body) });
  }
  if (url.pathname.startsWith("/api/content/annotations/")) {
    return method === "DELETE" ? empty(204) : json({ ok: true });
  }
  if (url.pathname === "/api/podcast/subscribe") {
    return json({
      id: Number(fixture.podcast.feedId),
      title: "Current Activity Feed",
      rss_url: "https://example.invalid/current-activity.xml",
    });
  }
  if (
    url.pathname ===
    `/api/podcast/episode/${fixture.podcast.episodeId}/favorite`
  ) {
    return json({ ok: true });
  }
  if (
    url.pathname.startsWith(
      `/api/podcast/playlists/${fixture.podcast.playlistId}/episodes/`,
    )
  ) {
    return json({
      id: fixture.podcast.playlistId,
      name: "Fixture playlist",
      is_default: false,
      created_at: FIXED_AT,
      updated_at: FIXED_AT,
      items:
        method === "DELETE"
          ? [
              {
                episode_id: Number(fixture.podcast.secondEpisodeId),
                added_at: FIXED_AT,
              },
            ]
          : url.pathname.endsWith("/move") &&
              requestBody(body).direction === "down"
            ? [
                {
                  episode_id: Number(fixture.podcast.secondEpisodeId),
                  added_at: FIXED_AT,
                },
                {
                  episode_id: Number(fixture.podcast.episodeId),
                  added_at: FIXED_AT,
                },
              ]
            : [
                {
                  episode_id: Number(fixture.podcast.episodeId),
                  added_at: FIXED_AT,
                },
                {
                  episode_id: Number(fixture.podcast.secondEpisodeId),
                  added_at: FIXED_AT,
                },
              ],
    });
  }
  if (url.pathname.startsWith("/api/study-basket/")) {
    if (method === "GET") {
      return json({
        lookup_items: [],
        bookmarked_sentences: [],
        unclear_marks: [],
      });
    }
    return json({ ok: true });
  }
  if (url.pathname.endsWith("/position/sync")) return json({ ok: true });
  if (url.pathname.includes("/episodes/batch")) {
    return json(
      [
        {
          id: fixture.podcast.episodeId,
          title: fixture.podcast.title,
        },
        {
          id: fixture.podcast.secondEpisodeId,
          title: fixture.podcast.secondTitle,
        },
      ].map((episode) => ({
        episode: {
          id: Number(episode.id),
          title: episode.title,
          audio_url: `/api/podcast/episode/${episode.id}/audio`,
        },
        feed: {
          id: Number(fixture.podcast.feedId),
          title: "Current Activity Feed",
        },
      })),
    );
  }
  if (url.pathname.startsWith(`/api/podcast/feed/${fixture.podcast.feedId}`)) {
    return json({
      feed: {
        id: Number(fixture.podcast.feedId),
        title: "Current Activity Feed",
        rss_url: "https://example.invalid/current-activity.xml",
      },
      is_subscribed: false,
      episodes: [
        {
          id: Number(fixture.podcast.episodeId),
          title: fixture.podcast.title,
          audio_url: `/api/podcast/episode/${fixture.podcast.episodeId}/audio`,
        },
      ],
    });
  }
  return null;
}

function visualResponse(method, url) {
  const fixture = currentActivityFixture;
  switch (url.pathname) {
    case "/api/content/catalog/comic":
      return json({
        source_type: "comic",
        items: [
          {
            id: fixture.comic.id,
            filename: "current-activity.cbz",
            title: fixture.comic.title,
            format: "cbz",
            page_count: 1,
            card_state: "new",
            progress_percent: 0,
          },
        ],
      });
    case "/api/content/ocr": {
      const sourceId =
        url.searchParams.get("source_id") || fixture.comic.sourceId;
      return json(fixtureOcr(sourceId));
    }
    case "/api/content/ocr/scan":
      return json(fixtureOcr(fixture.comic.sourceId));
    default:
      return null;
  }
}

function voiceResponse(method, url, body) {
  switch (url.pathname) {
    case "/api/inspect":
      return json({ accepted: true });
    case "/api/voice-practice/next-content":
      return json({
        text: "The ubiquity of smartphones changed communication.",
        source_word: "ubiquity",
        definition: "the state of being everywhere",
        translation: "无处不在",
        highlights: ["ubiquity"],
      });
    case "/api/voice-practice/word-examples":
      return json({
        word: "ubiquity",
        entries: [
          {
            senses: [
              {
                index: "1",
                definition: "the state of being everywhere",
                grammar_pattern: "noun",
                examples: [
                  {
                    text: "The ubiquity of smartphones changed communication.",
                    translation: "智能手机无处不在改变了沟通。",
                  },
                ],
              },
            ],
          },
        ],
        total_examples: 1,
        total_senses: 1,
      });
    case "/api/voice-practice/context":
      return json({ scenario: "Imagine seeing smartphones everywhere." });
    case "/api/voice-practice/interact":
      return json({
        audio_text:
          String(requestBody(body).user_intention) === "huh"
            ? "Ubiquity means being present everywhere."
            : "Good work. Continue with the next idea.",
        next_step:
          String(requestBody(body).user_intention) === "huh"
            ? "explain_en"
            : "original",
      });
    case "/api/voice-session/start":
      return json({ session_id: 9401 });
    case "/api/voice-session/heartbeat":
    case "/api/voice-session/end":
      return json({ accepted: true });
    default:
      return null;
  }
}

export function resolveCurrentActivityFixtureResponse({
  method = "GET",
  url,
  body,
}) {
  const parsedUrl = url instanceof URL ? url : new URL(url);
  const normalizedMethod = String(method).toUpperCase();
  return (
    commonResponse(normalizedMethod, parsedUrl) ||
    readingResponse(normalizedMethod, parsedUrl, body) ||
    reviewResponse(normalizedMethod, parsedUrl, body) ||
    mediaResponse(normalizedMethod, parsedUrl, body) ||
    visualResponse(normalizedMethod, parsedUrl, body) ||
    voiceResponse(normalizedMethod, parsedUrl, body) ||
    null
  );
}

async function fulfillFixtureRoute(route, descriptor) {
  if (descriptor.kind === "json") {
    await route.fulfill({ status: descriptor.status, json: descriptor.body });
    return;
  }
  if (descriptor.kind === "sse") {
    await route.fulfill({
      status: descriptor.status,
      contentType: "text/event-stream",
      body: descriptor.body,
    });
    return;
  }
  await route.fulfill({
    status: descriptor.status,
    contentType: descriptor.contentType,
    body: descriptor.body,
  });
}

function seedDeterministicAuthState() {
  const accountId = "desktop-activity-fixture";
  const tokenExpiry = Date.now() + 60 * 60 * 1000;
  const timestamp = "2026-08-26T00:00:00.000Z";
  window.localStorage.setItem("access_token", "desktop-activity-fixture-token");
  window.localStorage.setItem("token_expiry", String(tokenExpiry));
  window.localStorage.setItem(
    "auth_account_registry_v1",
    JSON.stringify({
      version: 1,
      activeAccountId: accountId,
      accounts: [
        {
          id: accountId,
          email: "activity-fixture@local.invalid",
          label: "Current Activity Fixture",
          backendBaseUrl: "http://127.0.0.1:8000",
          status: "active",
          createdAt: timestamp,
          lastUsedAt: timestamp,
        },
      ],
      tokensByAccountId: {
        [accountId]: {
          accessToken: "desktop-activity-fixture-token",
          tokenExpiry,
        },
      },
      migratedLegacy: true,
    }),
  );
}

async function installDeterministicBrowserState(page) {
  await page.addInitScript(seedDeterministicAuthState);
  await page.evaluate(seedDeterministicAuthState);
  await page.addInitScript(() => {
    window.__LL_ACTIVITY_FIXTURE_CAPTION_FAILURE__ = false;

    class FixtureAudio extends EventTarget {
      preload = "";
      currentTime = 0;
      duration = 120;
      playbackRate = 1;
      paused = true;
      ended = false;
      privateSrc = "";
      playbackTimer = null;

      constructor(src) {
        super();
        window.__LL_ACTIVITY_FIXTURE_AUDIO__ = this;
        if (src) this.src = src;
      }

      get src() {
        return this.privateSrc;
      }

      set src(value) {
        this.privateSrc = value;
        this.paused = true;
        this.ended = false;
        if (this.playbackTimer !== null) {
          window.clearInterval(this.playbackTimer);
          this.playbackTimer = null;
        }
        window.setTimeout(() => {
          this.dispatchEvent(new Event("loadedmetadata"));
          this.dispatchEvent(new Event("canplay"));
        }, 0);
      }

      async play() {
        this.paused = false;
        this.ended = false;
        this.dispatchEvent(new Event("play"));
        this.dispatchEvent(new Event("playing"));
        if (this.playbackTimer === null) {
          this.playbackTimer = window.setInterval(() => {
            if (this.paused || this.ended) return;
            this.currentTime = Math.min(
              this.duration,
              this.currentTime + 0.25 * this.playbackRate,
            );
            this.dispatchEvent(new Event("timeupdate"));
          }, 250);
        }
      }

      pause() {
        if (this.playbackTimer !== null) {
          window.clearInterval(this.playbackTimer);
          this.playbackTimer = null;
        }
        if (this.paused) return;
        this.paused = true;
        this.dispatchEvent(new Event("pause"));
      }

      load() {
        this.dispatchEvent(new Event("loadedmetadata"));
        this.dispatchEvent(new Event("canplay"));
      }
    }

    Object.defineProperty(window, "Audio", {
      configurable: true,
      writable: true,
      value: FixtureAudio,
    });

    const node = () => ({
      connect() {},
      disconnect() {},
    });
    class FixtureAudioContext {
      state = "running";
      sampleRate = 48_000;
      currentTime = 0;
      destination = node();

      createMediaElementSource() {
        return node();
      }

      createMediaStreamSource() {
        return node();
      }

      createScriptProcessor() {
        return { ...node(), onaudioprocess: null };
      }

      createGain() {
        return {
          ...node(),
          gain: {
            value: 1,
            setValueAtTime() {},
            exponentialRampToValueAtTime() {},
          },
        };
      }

      createOscillator() {
        return {
          ...node(),
          type: "sine",
          frequency: { setValueAtTime() {} },
          start() {},
          stop() {},
        };
      }

      async resume() {
        this.state = "running";
      }

      async close() {
        this.state = "closed";
      }
    }
    Object.defineProperty(window, "AudioContext", {
      configurable: true,
      writable: true,
      value: FixtureAudioContext,
    });

    class FixtureWebSocket {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      readyState = FixtureWebSocket.CONNECTING;
      onopen = null;
      onmessage = null;
      onerror = null;
      onclose = null;

      constructor() {
        window.setTimeout(() => {
          if (window.__LL_ACTIVITY_FIXTURE_CAPTION_FAILURE__) {
            this.onerror?.(new Event("error"));
            return;
          }
          this.readyState = FixtureWebSocket.OPEN;
          this.onopen?.(new Event("open"));
        }, 0);
      }

      send() {}

      close() {
        this.readyState = FixtureWebSocket.CLOSED;
        this.onclose?.(new CloseEvent("close", { code: 1000 }));
      }
    }
    Object.defineProperty(window, "WebSocket", {
      configurable: true,
      writable: true,
      value: FixtureWebSocket,
    });

    const cacheStorage = window.caches;
    if (cacheStorage) {
      const openCache = cacheStorage.open.bind(cacheStorage);
      Object.defineProperty(cacheStorage, "open", {
        configurable: true,
        value: async (name) => {
          const cache = await openCache(name);
          return new Proxy(cache, {
            get(target, property) {
              if (property === "match") {
                return async (key) => {
                  if (String(key).includes("/api/podcast/episode/42/")) {
                    return new Response(new Uint8Array([0]), {
                      headers: { "Content-Type": "audio/mpeg" },
                    });
                  }
                  return target.match(key);
                };
              }
              const value = Reflect.get(target, property, target);
              return typeof value === "function" ? value.bind(target) : value;
            },
          });
        },
      });
    }

    const mediaPrototype = window.HTMLMediaElement?.prototype;
    if (mediaPrototype) {
      Object.defineProperty(mediaPrototype, "play", {
        configurable: true,
        value: async function play() {
          this.dispatchEvent(new Event("play"));
          this.dispatchEvent(new Event("playing"));
        },
      });
      Object.defineProperty(mediaPrototype, "pause", {
        configurable: true,
        value: function pause() {
          this.dispatchEvent(new Event("pause"));
        },
      });
      Object.defineProperty(mediaPrototype, "load", {
        configurable: true,
        value: function load() {
          this.dispatchEvent(new Event("loadedmetadata"));
          this.dispatchEvent(new Event("canplay"));
        },
      });
    }
  });
}

export async function installCurrentActivityJourneyFixtures(page) {
  assert(page, "A Playwright page is required");
  await installDeterministicBrowserState(page);

  const state = {
    requests: [],
    mutations: [],
    unhandled: [],
  };

  await page.route(/^https?:\/\/[^/]+\/api(?:\/|$)/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    let body = null;
    try {
      body = request.postDataJSON();
    } catch {
      body = null;
    }
    const row = {
      method: request.method(),
      pathname: url.pathname,
      search: url.search,
    };
    state.requests.push(row);
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method())) {
      state.mutations.push(row);
    }

    const descriptor = resolveCurrentActivityFixtureResponse({
      method: request.method(),
      url,
      body,
    });
    if (!descriptor) {
      state.unhandled.push(row);
      await route.fulfill({
        status: 501,
        json: {
          detail: `Unhandled Current Activity fixture route: ${request.method()} ${url.pathname}`,
        },
      });
      return;
    }
    await fulfillFixtureRoute(route, descriptor);
  });

  return state;
}

export function fixtureUnhandledFindings(state) {
  return state.unhandled.map((request) => ({
    code: "fixture_api_unhandled",
    detail: `Deterministic fixture did not handle ${request.method} ${request.pathname}.`,
    actual: request,
    expected: "a declared deterministic API response",
  }));
}
