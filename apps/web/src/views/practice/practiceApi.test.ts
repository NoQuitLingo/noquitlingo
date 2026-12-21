import { beforeEach, describe, expect, it, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
}));

vi.mock("../../api/auth", () => apiMocks);

import {
  getPracticeDays,
  getPracticeToday,
  recommendPracticeSession,
  updatePracticeSettings,
} from "../../api/practice";

describe("practice API client", () => {
  beforeEach(() => {
    apiMocks.apiGet.mockReset();
    apiMocks.apiPost.mockReset();
    apiMocks.apiPut.mockReset();
  });

  it("scopes today and history to the learning language", async () => {
    apiMocks.apiGet.mockResolvedValue({});

    await getPracticeToday("Asia/Shanghai", "en");
    await getPracticeDays({ learningLanguage: "en" });

    expect(apiMocks.apiGet).toHaveBeenCalledWith(
      "/api/practice/today?timezone=Asia%2FShanghai&learning_language=en",
    );
    expect(apiMocks.apiGet).toHaveBeenCalledWith(
      "/api/practice/days?learning_language=en&limit=20&offset=0",
    );
  });

  it("does not submit an unsupported practice language", async () => {
    await expect(getPracticeToday("UTC", "fr")).rejects.toThrow(
      "unsupported_language",
    );
    expect(apiMocks.apiGet).not.toHaveBeenCalled();
  });

  it("posts recommendation and settings payloads", async () => {
    apiMocks.apiPost.mockResolvedValue({});
    apiMocks.apiPut.mockResolvedValue({});

    await recommendPracticeSession({
      learning_language: "en",
      quick_action: "one_minute",
    });
    await updatePracticeSettings({ feedback_mode: "target" });

    expect(apiMocks.apiPost).toHaveBeenCalledWith(
      "/api/practice/sessions/recommend",
      { learning_language: "en", quick_action: "one_minute" },
    );
    expect(apiMocks.apiPut).toHaveBeenCalledWith("/api/practice/settings", {
      feedback_mode: "target",
    });
  });
});
