import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiGetMock, apiPatchMock } = vi.hoisted(() => ({
  apiGetMock: vi.fn(),
  apiPatchMock: vi.fn(),
}));

vi.mock("../auth", () => ({
  apiGet: apiGetMock,
  apiPatch: apiPatchMock,
}));

import { preferencesApi } from "./preferences";

describe("preferencesApi", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("gets preferences", async () => {
    apiGetMock.mockResolvedValue({ revision: 0, preferences: {} });

    await preferencesApi.getPreferences();

    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/settings/preferences",
      undefined,
    );
  });

  it("patches preferences", async () => {
    const payload = { base_revision: 0, changes: { autoPronounce: false } };
    apiPatchMock.mockResolvedValue({
      revision: 1,
      preferences: payload.changes,
    });

    await preferencesApi.patchPreferences(payload);

    expect(apiPatchMock).toHaveBeenCalledWith(
      "/api/settings/preferences",
      payload,
      undefined,
    );
  });
});
