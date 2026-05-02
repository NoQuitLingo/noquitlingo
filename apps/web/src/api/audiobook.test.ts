import { describe, expect, it, vi } from "vitest";

import { apiPost } from "./auth";
import { transcribeAudiobook } from "./audiobook";

vi.mock("./auth", () => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(async () => ({ status: "pending" })),
  apiPut: vi.fn(),
}));

describe("audiobook api", () => {
  it("sends remote transcription url without API keys", async () => {
    await transcribeAudiobook(
      "book one",
      2,
      true,
      "http://worker/api/transcribe",
    );

    expect(apiPost).toHaveBeenCalledWith(
      "/api/content/audiobook/book%20one/transcribe?track=2",
      {
        force: true,
        remote_url: "http://worker/api/transcribe",
      },
    );
  });
});
