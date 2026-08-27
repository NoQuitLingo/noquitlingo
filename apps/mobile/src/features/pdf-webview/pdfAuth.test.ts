import { describe, expect, it, vi } from "vitest";

import { loadFreshPdfAccessToken } from "./pdfAuth";

const createAuth = (options: {
  tokens: Array<string | null>;
  expired?: boolean;
  refreshError?: Error;
}) => {
  const getAccessToken = vi.fn(async () => options.tokens.shift() ?? null);
  const isTokenExpired = vi.fn(async () => options.expired ?? false);
  const refreshAccessToken = options.refreshError
    ? vi.fn(async () => {
        throw options.refreshError;
      })
    : vi.fn(async () => undefined);
  return { getAccessToken, isTokenExpired, refreshAccessToken };
};

describe("loadFreshPdfAccessToken", () => {
  it("attempts refresh when no access token is currently cached", async () => {
    const auth = createAuth({ tokens: [null, "refreshed-token"] });

    await expect(loadFreshPdfAccessToken(auth, true)).resolves.toBe(
      "refreshed-token",
    );
    expect(auth.refreshAccessToken).toHaveBeenCalledOnce();
    expect(auth.getAccessToken).toHaveBeenCalledTimes(2);
  });

  it("keeps a still-valid token when a forced refresh is temporarily unavailable", async () => {
    const auth = createAuth({
      tokens: ["valid-token"],
      expired: false,
      refreshError: new Error("offline"),
    });

    await expect(loadFreshPdfAccessToken(auth, true)).resolves.toBe(
      "valid-token",
    );
  });

  it("does not reuse an expired token after refresh failure", async () => {
    const auth = createAuth({
      tokens: ["expired-token"],
      expired: true,
      refreshError: new Error("refresh rejected"),
    });

    await expect(loadFreshPdfAccessToken(auth)).resolves.toBeNull();
  });
});
