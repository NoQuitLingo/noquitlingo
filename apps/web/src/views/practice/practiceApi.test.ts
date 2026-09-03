import { beforeEach, describe, expect, it, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
}));

vi.mock("../../api/auth", () => apiMocks);

import {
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

  it("calls the practice today endpoint with timezone", async () => {
    apiMocks.apiGet.mockResolvedValue({});

    await getPracticeToday("Asia/Shanghai");

    expect(apiMocks.apiGet).toHaveBeenCalledWith(
      "/api/practice/today?timezone=Asia%2FShanghai",
    );
  });

  it("posts recommendation and settings payloads", async () => {
    apiMocks.apiPost.mockResolvedValue({});
    apiMocks.apiPut.mockResolvedValue({});

    await recommendPracticeSession({ quick_action: "one_minute" });
    await updatePracticeSettings({ feedback_mode: "target" });

    expect(apiMocks.apiPost).toHaveBeenCalledWith(
      "/api/practice/sessions/recommend",
      { quick_action: "one_minute" },
    );
    expect(apiMocks.apiPut).toHaveBeenCalledWith("/api/practice/settings", {
      feedback_mode: "target",
    });
  });
});
