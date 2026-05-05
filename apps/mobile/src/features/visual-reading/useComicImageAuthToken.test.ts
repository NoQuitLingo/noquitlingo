import { describe, expect, it, vi } from "vitest";

import {
  createComicImageAuthTokenLoader,
  loadFreshComicImageAuthToken,
  type ComicImageAuthService,
} from "./useComicImageAuthToken";

const createAuthService = ({
  expired = false,
  token = "old-token",
  refreshedToken = "new-token",
}: {
  expired?: boolean;
  token?: string | null;
  refreshedToken?: string | null;
} = {}): ComicImageAuthService => {
  let currentToken = token;
  return {
    getAccessToken: vi.fn(async () => currentToken),
    isTokenExpired: vi.fn(async () => expired),
    refreshAccessToken: vi.fn(async () => {
      currentToken = refreshedToken;
    }),
  };
};

describe("comic image auth token loading", () => {
  it("reuses a valid access token without refreshing", async () => {
    const authService = createAuthService({ expired: false, token: "valid-token" });

    await expect(loadFreshComicImageAuthToken(authService)).resolves.toBe(
      "valid-token",
    );

    expect(authService.refreshAccessToken).not.toHaveBeenCalled();
  });

  it("refreshes expired image tokens before returning them", async () => {
    const authService = createAuthService({ expired: true });

    await expect(loadFreshComicImageAuthToken(authService)).resolves.toBe(
      "new-token",
    );

    expect(authService.refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(authService.getAccessToken).toHaveBeenCalledTimes(2);
  });

  it("force-refreshes after image load failures", async () => {
    const authService = createAuthService({ expired: false });

    await expect(
      loadFreshComicImageAuthToken(authService, { forceRefresh: true }),
    ).resolves.toBe("new-token");

    expect(authService.refreshAccessToken).toHaveBeenCalledTimes(1);
  });

  it("deduplicates concurrent forced refreshes", async () => {
    let resolveRefresh: (() => void) | null = null;
    const authService = createAuthService({ expired: false });
    authService.refreshAccessToken = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveRefresh = resolve;
        }),
    );
    const loader = createComicImageAuthTokenLoader(authService);

    const first = loader.load({ forceRefresh: true });
    const second = loader.load({ forceRefresh: true });
    await Promise.resolve();
    expect(authService.refreshAccessToken).toHaveBeenCalledTimes(1);

    resolveRefresh?.();
    await expect(Promise.all([first, second])).resolves.toEqual([
      "old-token",
      "old-token",
    ]);
  });
});
