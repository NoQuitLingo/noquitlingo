import { describe, expect, it } from "vitest";
import { CacheReadError } from "../clientCache/errors";
import { assertReadRefreshSucceeded } from "./readRefreshFeedback";

describe("explicit read refresh feedback", () => {
  it("accepts successful single, paginated and grouped refresh outcomes", () => {
    expect(() =>
      assertReadRefreshSucceeded([
        { data: { result: { refreshFailed: false } } },
        [{ data: { pages: [{ result: { refreshFailed: false } }] } }],
        { data: { catalog: [] } },
        undefined,
      ]),
    ).not.toThrow();
  });

  it("accepts ordinary infinite-query pages without inventing a failed refresh", () => {
    expect(() =>
      assertReadRefreshSucceeded({
        data: {
          pages: [
            { items: [], total: 0 },
            { items: ["fixture"] },
            { result: null },
          ],
        },
      }),
    ).not.toThrow();
    expect(() =>
      assertReadRefreshSucceeded({
        data: { pages: [{ items: [] }, { result: { refreshFailed: true } }] },
      }),
    ).toThrow(CacheReadError);
  });

  it("does not mistake resolved retained-cache results for refresh success", () => {
    expect(() =>
      assertReadRefreshSucceeded({
        error: null,
        data: { result: { refreshFailed: true } },
      }),
    ).toThrow(CacheReadError);
    expect(() =>
      assertReadRefreshSucceeded([
        { error: null },
        [
          {
            data: {
              pages: [
                { result: { refreshFailed: false } },
                { result: { refreshFailed: true } },
              ],
            },
          },
        ],
      ]),
    ).toThrow(CacheReadError);
  });

  it("preserves direct and terminal-withdrawal errors for the explicit caller", () => {
    const failure = new CacheReadError("forbidden");
    expect(() => assertReadRefreshSucceeded({ error: failure })).toThrow(
      failure,
    );
    expect(() =>
      assertReadRefreshSucceeded({ data: { error: failure, result: null } }),
    ).toThrow(failure);
  });
});
