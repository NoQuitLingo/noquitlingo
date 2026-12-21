import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  clipTranscriptPosition,
  splitClipTranscript,
  type ClipTimedSpans,
} from "@lumoralingo/shared";

export function ClipTranscriptPassage({
  text,
  timedSpans,
  audio,
  viewport,
}: {
  text: string;
  timedSpans: ClipTimedSpans;
  audio: RefObject<HTMLAudioElement | null>;
  viewport: RefObject<HTMLElement | null>;
}) {
  const parts = useMemo(
    () => splitClipTranscript(text, timedSpans),
    [text, timedSpans],
  );
  const [{ active, next }, setPosition] = useState(() =>
    clipTranscriptPosition(timedSpans, audio.current?.currentTime ?? NaN),
  );
  const upcomingOffset =
    next >= 0
      ? parts.find((part) => part.spanIndex === next)?.offset
      : undefined;
  const passage = useRef<HTMLSpanElement>(null);
  const word = useRef<HTMLSpanElement>(null);
  const following = useRef(true);
  const expectedOffset = useRef(0);
  const placed = useRef(false);

  useLayoutEffect(() => {
    const element = audio.current;
    if (!element || !timedSpans?.length) return;
    let frame = 0;
    let previous: ReturnType<typeof clipTranscriptPosition> | undefined;
    const update = () => {
      const position = clipTranscriptPosition(timedSpans, element.currentTime);
      if (
        position.active !== previous?.active ||
        position.next !== previous?.next
      ) {
        previous = position;
        setPosition(position);
      }
    };
    const tick = () => {
      update();
      frame = element.paused || element.ended ? 0 : requestAnimationFrame(tick);
    };
    const sync = () => {
      cancelAnimationFrame(frame);
      tick();
    };
    const events = [
      "playing",
      "pause",
      "seeking",
      "seeked",
      "ended",
      "loadedmetadata",
    ];
    for (const event of events) element.addEventListener(event, sync);
    element.addEventListener("timeupdate", update);
    sync();
    return () => {
      cancelAnimationFrame(frame);
      for (const event of events) element.removeEventListener(event, sync);
      element.removeEventListener("timeupdate", update);
    };
  }, [audio, timedSpans]);

  useLayoutEffect(() => {
    const scroller = viewport.current;
    if (!scroller) return;
    const stopFollowing = () => {
      following.current = false;
    };
    expectedOffset.current = scroller.scrollTop;
    const onScroll = () => {
      if (Math.abs(scroller.scrollTop - expectedOffset.current) >= 1)
        stopFollowing();
    };
    scroller.addEventListener("wheel", stopFollowing, { passive: true });
    scroller.addEventListener("touchmove", stopFollowing, { passive: true });
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scroller.removeEventListener("wheel", stopFollowing);
      scroller.removeEventListener("touchmove", stopFollowing);
      scroller.removeEventListener("scroll", onScroll);
    };
  }, [viewport]);

  useLayoutEffect(() => {
    const scroller = viewport.current;
    const target = word.current ?? (!placed.current ? passage.current : null);
    if (!scroller || !target || !following.current) return;
    placed.current = true;
    const view = scroller.getBoundingClientRect();
    const span = target.getBoundingClientRect();
    // For a tall untimed passage reveal its beginning, not its bottom.
    if (span.top < view.top || span.height > view.height)
      scroller.scrollTop += span.top - view.top;
    else if (span.bottom > view.bottom)
      scroller.scrollTop += span.bottom - view.bottom;
    expectedOffset.current = scroller.scrollTop;
  }, [active, parts, viewport]);

  return (
    <span ref={passage}>
      {parts.map(({ text: part, offset, spanIndex }) => {
        const current = spanIndex >= 0 && spanIndex === active;
        return (
          <span
            key={offset}
            ref={current ? word : undefined}
            data-active-transcript-span={current || undefined}
            className={
              current
                ? "[text-shadow:0.65px_0_currentColor]"
                : upcomingOffset !== undefined && offset >= upcomingOffset
                  ? "text-text-muted"
                  : undefined
            }
          >
            {part}
          </span>
        );
      })}
    </span>
  );
}
