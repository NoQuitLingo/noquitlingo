import {
  getPodcastPlayerCollapseFallback,
  isTabNavigatorPath,
  mobileRoutes,
  shouldHideGlobalPlayerBar,
} from "./routes";
import {
  getMobileAuthGuardRedirect,
  getMobileAuthGuardRedirectRequestKey,
  getMobileLoginSuccessRedirect,
} from "./authGuard";

describe("mobile podcast routes under Jest", () => {
  it("admits only the exact capability-scoped device dictionary settings route without remote auth", () => {
    const input = { hasUser: false, deviceDictionarySettingsAvailable: true };
    expect(
      getMobileAuthGuardRedirect({
        ...input,
        segments: ["settings", "device-dictionaries"],
      }),
    ).toBeNull();
    expect(
      getMobileAuthGuardRedirect({
        ...input,
        segments: ["settings", "dictionaries"],
      }),
    ).toBe(mobileRoutes.authLogin());
    expect(
      getMobileAuthGuardRedirect({
        ...input,
        segments: ["settings", "account"],
      }),
    ).toBe(mobileRoutes.authLogin());
    expect(
      getMobileAuthGuardRedirect({
        ...input,
        deviceDictionarySettingsAvailable: false,
        segments: ["settings", "device-dictionaries"],
      }),
    ).toBe(mobileRoutes.authLogin());
    expect(
      getMobileAuthGuardRedirect({
        ...input,
        segments: ["settings", "device-dictionaries", "account"],
      }),
    ).toBe(mobileRoutes.authLogin());
  });
  it("keeps verification-only accounts out of learning, without redirecting the verification screen", () => {
    expect(
      getMobileAuthGuardRedirect({
        hasUser: true,
        requiresVerification: true,
        segments: ["reading", "book"],
      }),
    ).toBe("/auth/verify-email");
    expect(
      getMobileAuthGuardRedirect({
        hasUser: true,
        requiresVerification: true,
        segments: ["auth", "verify-email"],
      }),
    ).toBeNull();
    expect(
      getMobileAuthGuardRedirect({
        hasUser: true,
        requiresVerification: false,
        segments: ["auth", "verify-email"],
      }),
    ).toBe(mobileRoutes.tabHome());
  });
  it("builds native visual reading routes", () => {
    expect(mobileRoutes.visualReadingLibrary()).toBe(
      "/(tabs)/library?category=comics",
    );
    expect(mobileRoutes.comicReader("comic id")).toBe("/comic/comic%20id");
    expect(mobileRoutes.pdfReader("pdf id")).toBe("/pdf/pdf%20id");
    expect(mobileRoutes.visualPdfReader("pdf id")).toBe("/pdf-visual/pdf%20id");
  });

  it("builds dynamic content routes with encoded path segments", () => {
    expect(mobileRoutes.studyDetail("reading/source 1")).toBe(
      "/study/reading%2Fsource%201",
    );
    expect(mobileRoutes.podcastFeed("feed id")).toBe("/podcast/feed%20id");
    expect(mobileRoutes.podcastFeed("feed id", { title: "Hidden Brain" })).toBe(
      "/podcast/feed%20id?title=Hidden+Brain",
    );
    expect(mobileRoutes.unifiedPlayer("podcast", "episode id")).toBe(
      "/player/podcast/episode%20id",
    );
    expect(mobileRoutes.unifiedPlayer("audiobook", "book id")).toBe(
      "/player/audiobook/book%20id",
    );
    expect(mobileRoutes.audiobookDetail("book id")).toBe(
      "/audiobook/book%20id",
    );
    expect(mobileRoutes.audiobookNowPlaying("book id")).toBe(
      "/audiobook/listen/book%20id",
    );
  });

  it("builds canonical Library category routes without Sources aliases", () => {
    expect(mobileRoutes.tabLibrary()).toBe("/(tabs)/library");
    expect(mobileRoutes.tabLibrary({ category: "audiobooks" })).toBe(
      "/(tabs)/library?category=audiobooks",
    );
    expect(mobileRoutes.tabLibrary({ category: "comics" })).toBe(
      "/(tabs)/library?category=comics",
    );
    expect(mobileRoutes.audiobookLibrary()).toBe(
      "/(tabs)/library?category=audiobooks",
    );
    expect(mobileRoutes.podcastRoot()).toBe("/podcast");
    expect(mobileRoutes.visualReadingLibrary()).toBe(
      "/(tabs)/library?category=comics",
    );
    expect("tabSources" in mobileRoutes).toBe(false);
    expect("sources" in mobileRoutes).toBe(false);
  });

  it("builds the development design system route", () => {
    expect(mobileRoutes.designSystem()).toBe("/debug/design-system");
  });

  it("keeps product voice separate from Voice Lab", () => {
    expect(mobileRoutes.voice()).toBe("/voice");
    expect(mobileRoutes.voiceLab()).toBe("/voice-lab");
  });

  it("keeps a deterministic return target for the full-screen player", () => {
    expect(mobileRoutes.podcastPlayer(42, "/podcast/7")).toEqual({
      pathname: "/podcast/player",
      params: {
        episodeId: "42",
        returnTo: "/podcast/7",
      },
    });
  });

  it("does not expose the legacy native podcast intensive route", () => {
    expect("podcastIntensive" in mobileRoutes).toBe(false);
  });

  it("hides the global mini player on immersive routes while keeping the review hub available", () => {
    expect(shouldHideGlobalPlayerBar("/player/podcast/42")).toBe(true);
    expect(shouldHideGlobalPlayerBar("/player/audiobook/book-1")).toBe(true);
    expect(shouldHideGlobalPlayerBar("/audiobook/listen/book-1")).toBe(true);
    expect(shouldHideGlobalPlayerBar("/audiobook/book-1")).toBe(false);
    expect(shouldHideGlobalPlayerBar("/comic/book-1")).toBe(true);
    expect(shouldHideGlobalPlayerBar("/pdf/book-1")).toBe(true);
    expect(shouldHideGlobalPlayerBar("/pdf-visual/book-1")).toBe(true);
    expect(shouldHideGlobalPlayerBar("/debug/design-system")).toBe(true);
    expect(
      shouldHideGlobalPlayerBar(mobileRoutes.studyDetail("source-1")),
    ).toBe(true);
    expect(shouldHideGlobalPlayerBar(mobileRoutes.sentenceStudy())).toBe(false);
    expect(shouldHideGlobalPlayerBar("/")).toBe(false);
  });

  it("treats only the Podcast hub as a top-level tab route", () => {
    expect(isTabNavigatorPath("/podcast", ["podcast"])).toBe(true);
    expect(isTabNavigatorPath("/podcast", ["(tabs)", "podcast"])).toBe(true);
    expect(isTabNavigatorPath("/podcast/7", ["podcast", "[id]"])).toBe(false);
  });

  it("falls back to the podcast root when collapse has no reliable history", () => {
    expect(getPodcastPlayerCollapseFallback()).toBe("/podcast");
    expect(getPodcastPlayerCollapseFallback("/podcast/player")).toBe(
      "/podcast",
    );
    expect(getPodcastPlayerCollapseFallback("/podcast/7")).toBe("/podcast/7");
  });
});

describe("mobile auth guard under Jest", () => {
  it("admits standalone guest lookup without widening any nested route", () => {
    for (const hasUser of [false, true]) {
      expect(
        getMobileAuthGuardRedirect({
          hasUser,
          requiresVerification: true,
          segments: ["dictionary"],
        }),
      ).toBeNull();
    }
    expect(
      getMobileAuthGuardRedirect({
        hasUser: false,
        segments: ["dictionary", "account"],
      }),
    ).toBe(mobileRoutes.authLogin());
  });
  it.each(
    [
      [],
      ["(tabs)", "home"],
      ["library"],
      ["podcast"],
      ["podcast", "playlist", "one"],
      ["podcast", "preview"],
      ["podcast", "player"],
      ["reading", "one"],
      ["study", "one"],
      ["review", "podcast", "one"],
      ["settings", "account"],
      ["audiobook", "one"],
      ["comic", "one"],
      ["pdf", "one"],
      ["pdf-visual", "one"],
      ["books", "one"],
      ["performance", "analytics-debug"],
      ["debug", "design-system"],
      ["player", "podcast", "one"],
      ["player", "audiobook", "one"],
      ["unknown", "nested"],
    ].map((segments) => ({ segments })),
  )(
    "guards the protected family $segments in both account states",
    ({ segments }) => {
      expect(getMobileAuthGuardRedirect({ hasUser: false, segments })).toBe(
        mobileRoutes.authLogin(),
      );
      expect(
        getMobileAuthGuardRedirect({ hasUser: true, segments }),
      ).toBeNull();
    },
  );

  it("redirects a signed-out visit to email verification to sign-in", () => {
    expect(
      getMobileAuthGuardRedirect({
        hasUser: false,
        segments: ["auth", "verify-email"],
      }),
    ).toBe("/auth/login");
  });

  it("handles ordinary auth, query-array add-account mode and redirect identities", () => {
    for (const segments of [
      ["auth", "login"],
      ["auth", "register"],
    ]) {
      expect(
        getMobileAuthGuardRedirect({ hasUser: false, segments }),
      ).toBeNull();
      expect(getMobileAuthGuardRedirect({ hasUser: true, segments })).toBe(
        mobileRoutes.tabHome(),
      );
    }
    expect(
      getMobileAuthGuardRedirect({
        hasUser: true,
        segments: ["auth", "login"],
        mode: ["normal", "add-account"],
      }),
    ).toBeNull();
    expect(
      getMobileAuthGuardRedirect({
        hasUser: true,
        segments: ["auth", "register"],
        mode: "add-account",
      }),
    ).toBe(mobileRoutes.tabHome());
    expect(getMobileLoginSuccessRedirect({ mode: ["add-account"] })).toBe(
      mobileRoutes.tabSettings(),
    );
    expect(
      getMobileAuthGuardRedirect({
        hasUser: true,
        segments: ["auth", "login"],
        mode: "reauthenticate",
      }),
    ).toBeNull();
    expect(mobileRoutes.authReauthenticate("/settings/account")).toBe(
      "/auth/login?mode=reauthenticate&returnTo=%2Fsettings%2Faccount",
    );
    expect(
      getMobileLoginSuccessRedirect({
        mode: "reauthenticate",
        returnTo: "/settings/account",
      }),
    ).toBe("/settings/account");
    expect(
      getMobileLoginSuccessRedirect({
        mode: "reauthenticate",
        returnTo: "https://example.test",
      }),
    ).toBe(mobileRoutes.tabHome());
    const base = {
      hasUser: false,
      segments: ["auth", "login"],
      mode: "normal",
      redirectTarget: mobileRoutes.authLogin(),
    };
    const key = getMobileAuthGuardRedirectRequestKey(base);
    for (const change of [
      { hasUser: true },
      { mode: ["normal", "add-account"] },
      { redirectTarget: mobileRoutes.tabHome() },
    ])
      expect(
        getMobileAuthGuardRedirectRequestKey({ ...base, ...change }),
      ).not.toBe(key);
    expect(
      getMobileAuthGuardRedirectRequestKey({ ...base, mode: ["normal"] }),
    ).toBe(key);
  });
  it("builds a stable add-account route without query timing", () => {
    expect(mobileRoutes.authAddAccount()).toBe("/auth/add-account");
  });

  it("redirects signed-in users away from normal auth routes", () => {
    expect(
      getMobileAuthGuardRedirect({
        hasUser: true,
        segments: ["auth", "login"],
      }),
    ).toBe(mobileRoutes.tabHome());
  });

  it("keeps signed-in users on the add-account login route", () => {
    expect(
      getMobileAuthGuardRedirect({
        hasUser: true,
        segments: ["auth", "login"],
        mode: "add-account",
      }),
    ).toBeNull();
  });

  it("keeps signed-in users on the dedicated add-account route", () => {
    expect(
      getMobileAuthGuardRedirect({
        hasUser: true,
        segments: ["auth", "add-account"],
      }),
    ).toBeNull();
  });

  it("sends successful add-account logins back to Settings", () => {
    expect(getMobileLoginSuccessRedirect({ mode: "add-account" })).toBe(
      mobileRoutes.tabSettings(),
    );
    expect(getMobileLoginSuccessRedirect({ mode: undefined })).toBeNull();
  });

  it("deduplicates repeated redirect requests without collapsing distinct source routes", () => {
    const redirectTarget = mobileRoutes.authLogin();
    const firstRequest = getMobileAuthGuardRedirectRequestKey({
      hasUser: false,
      segments: ["reading", "one"],
      redirectTarget,
    });

    expect(
      getMobileAuthGuardRedirectRequestKey({
        hasUser: false,
        segments: ["reading", "one"],
        redirectTarget,
      }),
    ).toBe(firstRequest);
    expect(
      getMobileAuthGuardRedirectRequestKey({
        hasUser: false,
        segments: ["study", "one"],
        redirectTarget,
      }),
    ).not.toBe(firstRequest);
  });
});
