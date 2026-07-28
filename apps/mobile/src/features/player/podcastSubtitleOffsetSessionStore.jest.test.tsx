import { act, renderHook } from "@testing-library/react-native";

import {
  resetPodcastSubtitleOffsetSessionStoreForTests,
  usePodcastSubtitleOffsetSession,
} from "./podcastSubtitleOffsetSessionStore";

const episode42 = {
  accountScopeKey: "account=1|backend=api-a",
  episodeId: 42,
};

describe("usePodcastSubtitleOffsetSession", () => {
  beforeEach(() => {
    resetPodcastSubtitleOffsetSessionStoreForTests();
  });

  it("restores the same episode offset when the player route mounts again", () => {
    const firstPlayback = renderHook(() =>
      usePodcastSubtitleOffsetSession(episode42),
    );

    act(() => {
      firstPlayback.result.current.setOffsetSeconds(1.2);
    });
    expect(firstPlayback.result.current.offsetSeconds).toBe(1.2);
    firstPlayback.unmount();

    const replay = renderHook(() =>
      usePodcastSubtitleOffsetSession(episode42),
    );
    expect(replay.result.current.offsetSeconds).toBe(1.2);
    replay.unmount();

    const anotherEpisode = renderHook(() =>
      usePodcastSubtitleOffsetSession({ ...episode42, episodeId: 43 }),
    );
    expect(anotherEpisode.result.current.offsetSeconds).toBe(0);
  });
});
