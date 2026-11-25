import { expect, it } from "vitest";
import { fitClipWorkspace } from "./clipWorkspaceLayout";

it("caps each waveform and gives the remaining height to the reader", () => {
  const listen = fitClipWorkspace(420, 24, null, 1);
  const short = fitClipWorkspace(420, 24, 116, 1);
  const long = fitClipWorkspace(420, 24, 1150, 1);
  expect(listen.waveHeight).toBe(112);
  expect(short.waveHeight).toBe(64);
  expect(short.readerMaxHeight).toBeGreaterThanOrEqual(116);
  expect(long.waveHeight).toBe(64);
  expect(long.readerMaxHeight).toBeGreaterThan(200);
  expect(long.waveHeight + long.readerMaxHeight! + 24).toBeLessThan(420);
});

it("uses the page scroller instead of trapping enlarged text in a tiny reader", () => {
  const tight = fitClipWorkspace(168, 32, 970, 1.6);
  expect(tight.readerMaxHeight).toBeUndefined();
  expect(tight.waveHeight).toBeGreaterThanOrEqual(48);
});
