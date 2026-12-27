import { expect, it, vi } from "vitest";
import { apiPost } from "../auth";
import { liveAssistantApi } from "./liveAssistant";

vi.mock("../auth", () => ({ apiPost: vi.fn() }));

it("renews the attached Lab session on the fixture-only API route", async () => {
  vi.mocked(apiPost).mockResolvedValue(30);
  const current = () => true;
  const lifetime = await liveAssistantApi.renewLabAccess(
    "start-1",
    current,
    new AbortController().signal,
  );
  expect(apiPost).toHaveBeenCalledWith(
    "/api/_fixture/assistant/v2/renew",
    { start_event_id: "start-1" },
    expect.objectContaining({ isCurrent: current }),
  );
  expect(lifetime).toBe(30_000);
});
