import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiGetMock, apiPostMock } = vi.hoisted(() => ({
  apiGetMock: vi.fn(),
  apiPostMock: vi.fn(),
}));

vi.mock("../auth", () => ({
  apiGet: apiGetMock,
  apiPost: apiPostMock,
}));

import { readingPreviewDiagnosticsApi } from "./reading-preview-diagnostics";

describe("readingPreviewDiagnosticsApi", () => {
  beforeEach(() => vi.clearAllMocks());

  it("uploads one bounded session snapshot", async () => {
    const snapshot = {
      schema_version: 1 as const,
      session_id: "74470d1e-8a68-4a86-9782-ca5d16376d8c",
      upload_sequence: 1,
      started_at: "2026-08-29T00:00:00.000Z",
      captured_at: "2026-08-29T00:00:01.000Z",
      source_hash: `sha256:${"a".repeat(64)}`,
      source_type: "epub",
      app: { channel: "preview", version: "1.0.0" },
      device: { platform: "android" as const, os_version: "16" },
      viewport: { width: 400, height: 800, pixel_ratio: 2, font_scale: 1 },
      events: [],
    };
    apiPostMock.mockResolvedValue({ session_id: snapshot.session_id });

    await readingPreviewDiagnosticsApi.upload(snapshot);

    expect(apiPostMock).toHaveBeenCalledWith(
      "/api/diagnostics/reading-preview/sessions",
      snapshot,
    );
  });

  it("builds an admin list query without leaking it into path segments", async () => {
    apiGetMock.mockResolvedValue({ sessions: [] });

    await readingPreviewDiagnosticsApi.list({
      userId: 7,
      allUsers: true,
      limit: 10,
    });

    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/diagnostics/reading-preview/sessions?user_id=7&all_users=true&limit=10",
    );
  });
});
