// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { authService } from "@lumoralingo/api";
import {
  bindClientPolicyAdmission,
  refreshClientCapabilities,
} from "../client-policy";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { useFeedbackCapability } from "./useFeedbackCapability";

let unbind: () => void;
afterEach(() => {
  cleanup();
  unbind();
  authService.setSessionScope(null);
  vi.restoreAllMocks();
});

it("discards a retired response, allows explicit retry, and hides locked feedback", async () => {
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("same-owner");
  authService.setSessionScope("same-owner");
  unbind = bindClientPolicyAdmission(cache);
  const response = (state: "available" | "locked") =>
    Response.json({
      schema_version: 1,
      backend_version: null,
      features: { feedback: { state } },
    });
  let epoch = 1;
  vi.spyOn(authService, "captureRuntimeGuard").mockImplementation(() => {
    const captured = epoch;
    return () => captured === epoch;
  });
  let resolve!: (value: Response) => void;
  vi.spyOn(authService, "authFetch")
    .mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    )
    .mockResolvedValueOnce(response("available"))
    .mockResolvedValueOnce(response("locked"));
  const view = renderHook(() => useFeedbackCapability("same-owner"));
  expect(view.result.current.data).toBeNull();
  expect(view.result.current.error).toBe(false);
  epoch++;
  await act(async () => {
    resolve(response("available"));
  });
  await waitFor(() => expect(view.result.current.error).toBe(true));
  expect(view.result.current.data).toBeNull();
  await act(async () => view.result.current.reload());
  expect(view.result.current.data?.enabled).toBe(true);
  expect(view.result.current.error).toBe(false);
  await act(async () => {
    await refreshClientCapabilities();
  });
  expect(view.result.current.data?.enabled).toBe(false);
  expect(view.result.current.error).toBe(false);
});
