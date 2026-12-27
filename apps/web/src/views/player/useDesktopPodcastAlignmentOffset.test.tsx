// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { authService } from "@noquitlingo/api";
import {
  getDesktopExportedAudioRecord,
  setDesktopExportedAudioPath,
} from "../../utils/desktopAudioLibrary";
import { useDesktopPodcastAlignmentOffset } from "./useDesktopPodcastAlignmentOffset";

const EPISODE_ID = 42;
const DOWNLOAD = "C:/Downloads/42_episode.mp3";
const MANUAL_OFFSET = 0.3;

beforeEach(async () => {
  localStorage.clear();
  authService.setSessionScope("account-a");
  await setDesktopExportedAudioPath(EPISODE_ID, DOWNLOAD, {
    size: 4096,
    mtimeMs: 1,
  });
});
afterEach(() => {
  cleanup();
  authService.setSessionScope(null);
});

function openPlayer(initialRevision = "first-transcript") {
  const download = getDesktopExportedAudioRecord(EPISODE_ID) ?? undefined;
  return renderHook(
    (transcriptRevision) =>
      useDesktopPodcastAlignmentOffset({
        identity: `playback-${transcriptRevision}`,
        manualOffset: MANUAL_OFFSET,
        episodeId: EPISODE_ID,
        download,
        transcriptRevision,
      }),
    { initialProps: initialRevision },
  );
}

describe("Downloaded podcast alignment", () => {
  it("restores the auto-aligned and adjusted offset on reopen and persists Reset", () => {
    const first = openPlayer();
    act(() => first.result.current.apply(-1.6));
    act(() => first.result.current.adjust(0.1));
    expect(first.result.current).toMatchObject({
      isAutomatic: true,
      seconds: -1.5,
    });
    first.unmount();

    const reopened = openPlayer();
    expect(reopened.result.current).toMatchObject({
      isAutomatic: true,
      seconds: -1.5,
    });
    act(() => reopened.result.current.clear());
    reopened.unmount();
    expect(openPlayer().result.current).toMatchObject({
      isAutomatic: false,
      seconds: MANUAL_OFFSET,
    });
  });

  it("drops the durable alignment when a different transcript takes over", () => {
    const player = openPlayer();
    act(() => player.result.current.apply(2));
    player.rerender("second-transcript");
    expect(player.result.current).toMatchObject({
      isAutomatic: false,
      seconds: MANUAL_OFFSET,
    });
    player.unmount();
    expect(openPlayer().result.current.isAutomatic).toBe(false);
  });

  it("rejects a late result for a replaced copy or previous account", async () => {
    const original = openPlayer();
    await setDesktopExportedAudioPath(EPISODE_ID, DOWNLOAD, {
      size: 4096,
      mtimeMs: 2,
    });
    act(() => original.result.current.apply(2));
    expect(
      getDesktopExportedAudioRecord(EPISODE_ID)?.subtitleAlignment,
    ).toBeUndefined();
    original.unmount();

    const next = openPlayer();
    authService.setSessionScope("account-b");
    authService.setSessionScope("account-a");
    act(() => next.result.current.apply(1));
    expect(
      getDesktopExportedAudioRecord(EPISODE_ID)?.subtitleAlignment,
    ).toBeUndefined();
  });
});
