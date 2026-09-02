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

  it("uses stable user copy for the current request error", () => {
    const setError = vi.fn();

    applyDashboardRequestError({
      requestVersion: 2,
      currentVersion: 2,
      error: new Error("GET https://private.example?token=secret failed"),
      setError,
    });

    expect(setError).toHaveBeenCalledWith(
      "We couldn't load your home screen. Try again.",
    );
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
