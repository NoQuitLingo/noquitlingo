import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
  getAuthBaseUrl: vi.fn(),
}));
const desktopMock = vi.hoisted(() => ({
  getDesktopRuntimeInfo: vi.fn(),
  isDesktopRuntime: vi.fn(),
}));

vi.mock("./auth", () => authMock);
vi.mock("../utils/desktopBridge", () => desktopMock);

import {
  loadDesktopNavigationCatalog,
  mergeDesktopAudiobooksIntoSourceSummary,
} from "./navDashboard";
import type { NavigationSummary } from "@noquitlingo/shared/client-cache";

const remoteSummary: NavigationSummary = {
  schema_version: "1.0",
  collections: {
    reading: { count: 0, previews: [] },
    podcast: { count: 0, previews: [] },
    audiobook: {
      count: 2,
      previews: [
        {
          id: "audiobook:The Corroding",
          source_type: "audiobook",
          item_id: "The Corroding",
          title: "The Corroding",
          canonical_id: "urn:uuid:the-corroding",
          track_count: 75,
        },
        {
          id: "audiobook:AlicesAdventuresInWonderland",
          source_type: "audiobook",
          item_id: "AlicesAdventuresInWonderland",
          title: "AlicesAdventuresInWonderland",
          canonical_id: "urn:uuid:alice-in-wonderland",
          track_count: 13,
        },
      ],
    },
    "visual-reading": { count: 0, previews: [] },
  },
};

describe("Desktop source summary with a remote active account", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    desktopMock.isDesktopRuntime.mockReturnValue(true);
    desktopMock.getDesktopRuntimeInfo.mockResolvedValue({
      platform: "win32",
      appVersion: "0.0.0-test",
      desktopRuntimeMode: "local-only",
      cloudSyncEnabled: false,
      localMergeRequired: false,
      recoveryFallback: false,
      backendMode: "external",
      backendBaseUrl: "http://127.0.0.1:8000",
      backendIsLocal: true,
      localContentBaseUrl: "http://127.0.0.1:8000",
      dictionaryMode: "off",
      dictionaryBaseUrl: "",
      dictionaryIsLocal: false,
      appUrl: "http://127.0.0.1:5173",
      logPath: "D:\\Logs\\desktop.log",
    });
    authMock.getAuthBaseUrl.mockReturnValue("https://cloud.example.test");
    authMock.apiGet.mockResolvedValue(remoteSummary);
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify([
              {
                id: "AlicesAdventuresInWonderland",
                title: "AlicesAdventuresInWonderland",
                canonical_id: "urn:uuid:alice-in-wonderland",
                track_count: 13,
              },
              {
                id: "mobile-e2e-audiobook",
                title: "Mobile E2E Audiobook",
                track_count: 1,
              },
              {
                id: "The Corroding",
                title: "The Corroding",
                canonical_id: "urn:uuid:the-corroding",
                track_count: 75,
              },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
      ),
    );
  });

  it("keeps the remote catalog and adds the independent local catalog", async () => {
    const catalog = await loadDesktopNavigationCatalog(() => true);
    const result = mergeDesktopAudiobooksIntoSourceSummary(
      remoteSummary,
      catalog!.items,
      { previewLimit: 5000 },
    );

    expect(fetch).toHaveBeenCalledWith(
      "http://127.0.0.1:8000/api/content/audiobook/",
      expect.objectContaining({ credentials: "omit" }),
    );
    expect(authMock.apiGet).not.toHaveBeenCalled();
    expect(result.collections.audiobook.count).toBe(3);
    expect(result.collections.audiobook.previews).toMatchObject([
      {
        id: "audiobook:AlicesAdventuresInWonderland",
        audiobook_origin: "auto",
        audiobook_availability: ["local", "remote"],
      },
      {
        id: "audiobook:local:mobile-e2e-audiobook",
        audiobook_origin: "local",
      },
      {
        id: "audiobook:The Corroding",
        audiobook_origin: "auto",
        audiobook_availability: ["local", "remote"],
      },
    ]);
  });
});
