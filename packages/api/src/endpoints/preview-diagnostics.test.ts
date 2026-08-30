import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiGetMock, apiPostMock } = vi.hoisted(() => ({
  apiGetMock: vi.fn(),
  apiPostMock: vi.fn(),
}));

vi.mock("../auth", () => ({
  apiGet: apiGetMock,
  apiPost: apiPostMock,
}));

import { previewDiagnosticsApi } from "./preview-diagnostics";

describe("previewDiagnosticsApi", () => {
  beforeEach(() => vi.clearAllMocks());

  it("uploads one bounded module session snapshot", async () => {
    const snapshot = {
      schema_version: 1 as const,
      session_id: "74470d1e-8a68-4a86-9782-ca5d16376d8c",
      upload_sequence: 1,
      module: "voice_dictation",
      started_at: "2026-08-29T00:00:00.000Z",
      captured_at: "2026-08-29T00:00:01.000Z",
      subject_hash: `sha256:${"a".repeat(64)}`,
      subject_type: "contextual_lookup",
      app: { channel: "preview", version: "1.0.0" },
      device: { platform: "android" as const, os_version: "16" },
      viewport: { width: 400, height: 800, pixel_ratio: 2, font_scale: 1 },
      events: [],
    };
    apiPostMock.mockResolvedValue({ session_id: snapshot.session_id });

    await previewDiagnosticsApi.upload(snapshot);

    expect(apiPostMock).toHaveBeenCalledWith(
      "/api/diagnostics/preview/sessions",
      snapshot,
    );
  });

  it("builds a module-filtered admin query without path leakage", async () => {
    apiGetMock.mockResolvedValue({ sessions: [] });

    await previewDiagnosticsApi.list({
      userId: 7,
      allUsers: true,
      module: "voice_dictation",
      limit: 10,
    });

    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/diagnostics/preview/sessions?user_id=7&all_users=true&module=voice_dictation&limit=10",
    );
  });
});
