import { describe, expect, it, vi } from "vitest";

import {
  applyDashboardRequestError,
  finishDashboardRequestLoading,
} from "./dashboardRequestState";

describe("dashboardRequestState", () => {
  it("ignores stale request errors", () => {
    const setError = vi.fn();

    applyDashboardRequestError({
      requestVersion: 1,
      currentVersion: 2,
      error: new Error("stale failure"),
      setError,
    });

    expect(setError).not.toHaveBeenCalled();
  });

  it("does not clear loading for stale requests", () => {
    const setLoading = vi.fn();

    finishDashboardRequestLoading({
      requestVersion: 1,
      currentVersion: 2,
      silent: false,
      setLoading,
    });

    expect(setLoading).not.toHaveBeenCalled();
  });
});
