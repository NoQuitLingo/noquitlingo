import { expect, it } from "vitest";
import { UserSpeechActivity } from "./speechActivity";

// Two loud 40 ms mic packets are long enough to trip a local onset detector.
const loud = new Int16Array(640).fill(16000).buffer;

it.each(["gemini", "openai"] as const)(
  "waits for %s speech instead of taking a camera turn from mic volume",
  (provider) => {
    const edges: boolean[] = [];
    const speech = new UserSpeechActivity(provider, (active) =>
      edges.push(active),
    );
    try {
      speech.pcm(loud, false);
      speech.pcm(loud, false);
      expect(edges).toEqual([]);
      speech.remote(true, 80);
      speech.remote(false, 120);
      speech.pcm(loud, false);
      speech.pcm(loud, false);
      expect(edges).toEqual([true, false]);
    } finally {
      speech.micOff();
    }
  },
);

it("keeps the local onset for GPT-Live, which supplies no speech edges", () => {
  const edges: boolean[] = [];
  const speech = new UserSpeechActivity("openai_live", (active) =>
    edges.push(active),
  );
  speech.pcm(loud, false);
  speech.pcm(loud, false);
  speech.micOff();
  expect(edges).toEqual([true, false]);
});
