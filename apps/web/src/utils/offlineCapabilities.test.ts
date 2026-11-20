import { describe, expect, it } from "vitest";

import {
  canUseLocalOnlyRoute,
  getLocalOnlyRouteCapability,
} from "./offlineCapabilities";

describe("Local-Only route capability registry", () => {
  it.each([
    ["/nav", "app_shell"],
    ["/settings", "settings"],
    ["/library", "source_library"],
    ["/reading", "reading"],
    ["/sentence-study", "sentence_study"],
    ["/review", "content_review"],
    ["/review/chapter", "content_review"],
    ["/weak-points", "vocabulary"],
    ["/performance", "analytics"],
    ["/podcast", "podcast_library"],
    ["/podcast/feed/123", "podcast_feed_detail"],
    ["/podcast/search", "podcast_discovery"],
    ["/podcast/downloads", "podcast_playback"],
    ["/podcast/favorites", "podcast_favorites"],
    ["/podcast/playlists", "podcast_playlists"],
    ["/podcast/playlist/local-1", "podcast_playlists"],
    ["/player/podcast/42", "podcast_intensive_listening"],
  ])("marks %s as locally available", (pathname, featureId) => {
    const capability = getLocalOnlyRouteCapability(pathname);

    expect(capability.featureId).toBe(featureId);
    expect(capability.dataSource).toBe("desktop-local");
    expect(capability.requiresCloudAuth).toBe(false);
    expect(canUseLocalOnlyRoute(pathname)).toBe(true);
  });

  it.each([
    "/settings/about",
    "/settings/whats-new",
    "/settings/open-source-licenses",
  ])(
    "allows %s in Local-Only mode as a read-only surface without networking",
    (pathname) => {
      expect(getLocalOnlyRouteCapability(pathname)).toMatchObject({
        state: "available_local",
        canRead: true,
        canWrite: false,
        canQueueMutation: false,
        requiresCloudAuth: false,
        requiresNetwork: false,
      });
    },
  );

  it("keeps network-backed podcast discovery available in Local-Only mode", () => {
    const capability = getLocalOnlyRouteCapability("/podcast/search");

    expect(capability.featureId).toBe("podcast_discovery");
    expect(capability.state).toBe("available_local");
    expect(capability.requiresNetwork).toBe(true);
    expect(capability.requiresCloudAuth).toBe(false);
    expect(capability.canRead).toBe(true);
    expect(capability.canWrite).toBe(true);
    expect(capability.canQueueMutation).toBe(false);
    expect(canUseLocalOnlyRoute("/podcast/search")).toBe(true);
  });

  it("marks provider-backed routes as setup-required, not cloud login", () => {
    const capability = getLocalOnlyRouteCapability("/voice");

    expect(capability.featureId).toBe("voice_practice");
    expect(capability.state).toBe("requires_provider_setup");
    expect(capability.requiresConfiguredProvider).toBe(true);
    expect(capability.requiresCloudAuth).toBe(false);
    expect(capability.providerStatus).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          domain: "ai",
          configured: false,
          requiresNetwork: false,
          sendsContentOffDevice: false,
        }),
      ]),
    );
  });

  it("keeps configured provider status visible when a local route adapter is missing", () => {
    const capability = getLocalOnlyRouteCapability("/voice", {
      settings: {
        providerSettings: {
          voice: {
            mode: "remote",
            provider: "custom-voice",
            endpointUrl: "https://voice.example.test",
            configured: true,
          },
        },
      },
    });

    expect(capability.featureId).toBe("voice_practice");
    expect(capability.state).toBe("not_supported_yet");
    expect(capability.requiresConfiguredProvider).toBe(false);
    expect(capability.requiresCloudAuth).toBe(false);
    expect(capability.providerStatus).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          domain: "voice",
          mode: "remote",
          configured: true,
          requiresNetwork: true,
          sendsContentOffDevice: true,
        }),
      ]),
    );
  });

  it("keeps Sentence Study locally available while provider-backed help stays out-of-band", () => {
    const capability = getLocalOnlyRouteCapability("/sentence-study", {
      settings: {
        providerSettings: {
          ai: {
            mode: "local",
            endpointUrl: "http://127.0.0.1:11434",
            configured: true,
          },
        },
      },
    });

    expect(capability.featureId).toBe("sentence_study");
    expect(capability.state).toBe("available_local");
    expect(capability.canRead).toBe(true);
    expect(capability.canWrite).toBe(true);
    expect(capability.canQueueMutation).toBe(true);
    expect(capability.requiresConfiguredProvider).toBe(false);
    expect(capability.requiresCloudAuth).toBe(false);
    expect(
      canUseLocalOnlyRoute("/sentence-study", {
        settings: {
          providerSettings: {
            ai: {
              mode: "local",
              endpointUrl: "http://127.0.0.1:11434",
              configured: true,
            },
          },
        },
      }),
    ).toBe(true);
  });

  it("keeps podcast intensive listening locally available while exposing transcription provider state", () => {
    const capability = getLocalOnlyRouteCapability("/player/podcast/42", {
      settings: {
        providerSettings: {
          transcription: {
            mode: "remote",
            endpointUrl: "http://127.0.0.1:9000/api/transcribe",
            configured: true,
          },
        },
      },
    });

    expect(capability.featureId).toBe("podcast_intensive_listening");
    expect(capability.state).toBe("available_local");
    expect(capability.canRead).toBe(true);
    expect(capability.canWrite).toBe(true);
    expect(capability.canQueueMutation).toBe(true);
    expect(capability.requiresConfiguredProvider).toBe(false);
    expect(capability.requiresCloudAuth).toBe(false);
    expect(capability.providerStatus).toEqual([
      expect.objectContaining({
        domain: "transcription",
        mode: "remote",
        configured: true,
        requiresNetwork: true,
        sendsContentOffDevice: true,
      }),
    ]);
  });

  it("keeps the review workspace locally writable for sentence and reading review", () => {
    const capability = getLocalOnlyRouteCapability("/review");

    expect(capability.featureId).toBe("content_review");
    expect(capability.state).toBe("available_local");
    expect(capability.canRead).toBe(true);
    expect(capability.canWrite).toBe(true);
    expect(capability.canQueueMutation).toBe(true);
    expect(capability.requiresCloudAuth).toBe(false);
    expect(canUseLocalOnlyRoute("/review")).toBe(true);
  });

  it("keeps the Books library locally writable for local imports", () => {
    const capability = getLocalOnlyRouteCapability("/library");

    expect(capability.featureId).toBe("source_library");
    expect(capability.state).toBe("available_local");
    expect(capability.canRead).toBe(true);
    expect(capability.canWrite).toBe(true);
    expect(capability.canQueueMutation).toBe(true);
    expect(capability.requiresCloudAuth).toBe(false);
    expect(canUseLocalOnlyRoute("/library")).toBe(true);
  });

  it("keeps the Stats page locally readable without treating debug pages as local", () => {
    const capability = getLocalOnlyRouteCapability("/performance");

    expect(capability.featureId).toBe("analytics");
    expect(capability.state).toBe("available_local");
    expect(capability.canRead).toBe(true);
    expect(capability.canWrite).toBe(false);
    expect(capability.canQueueMutation).toBe(false);
    expect(capability.requiresCloudAuth).toBe(false);
    expect(canUseLocalOnlyRoute("/performance")).toBe(true);

    const debugCapability = getLocalOnlyRouteCapability(
      "/debug/analytics-tracker",
    );
    expect(debugCapability.featureId).toBe("debug");
    expect(debugCapability.state).toBe("requires_cloud_or_self_hosted");
    expect(canUseLocalOnlyRoute("/debug/analytics-tracker")).toBe(false);
  });
});
