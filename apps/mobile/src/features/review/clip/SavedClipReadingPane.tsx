import { memo, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { ScrollView, Text, View } from "react-native";
import type { PodcastReviewClipResponse } from "@lumoralingo/api";
import { splitClipTranscript } from "@lumoralingo/shared";
import { useThemedStyles } from "../../../theme/mobileThemeContext";
import { clipLineScrollOffset } from "./clipWorkspaceLayout";
import { ReaderFrame } from "./TaskMotion";
import { styles } from "./styles";

type TextLine = { text?: string; y: number; height: number };

function spanBounds(lines: TextLine[], text: string, from: number, to: number) {
  let cursor = 0;
  let top: number | undefined;
  for (const line of lines) {
    const content = line.text?.trimEnd();
    if (content === undefined) return undefined;
    if (!content) continue;
    const start = text.indexOf(content, cursor);
    if (start < 0 || text.slice(cursor, start).trim()) return undefined;
    cursor = start + content.length;
    if (top === undefined && from < cursor) top = line.y;
    if (top !== undefined && to <= cursor)
      return { y: top, height: line.y + line.height - top };
  }
  return undefined;
}

export const SavedClipReadingPane = memo(function SavedClipReadingPane({
  clip,
  activeSpan,
  nextSpan,
  height,
  manual,
  onContentHeight,
  onInlinePassage,
}: {
  clip: PodcastReviewClipResponse;
  activeSpan: number;
  nextSpan: number;
  height: number | undefined;
  manual: RefObject<boolean>;
  onContentHeight: (height: number) => void;
  onInlinePassage: (y: number, lineHeight?: number) => void;
}) {
  const st = useThemedStyles(styles);
  const scroll = useRef<ScrollView>(null);
  const target = useRef<{ y: number; height: number } | null>(null);
  const lines = useRef<TextLine[]>([]);
  const viewport = useRef(0);
  const content = useRef(0);
  const offset = useRef(0);
  const placed = useRef(0);
  const parts = useMemo(
    () => splitClipTranscript(clip.transcript, clip.timed_spans),
    [clip.transcript, clip.timed_spans],
  );
  const activePart =
    activeSpan >= 0
      ? parts.find((part) => part.spanIndex === activeSpan)
      : undefined;
  const upcomingOffset =
    nextSpan >= 0
      ? parts.find((part) => part.spanIndex === nextSpan)?.offset
      : undefined;

  function follow() {
    const passage = target.current;
    if (manual.current || !passage) return;
    const bounds = activePart
      ? spanBounds(
          lines.current,
          clip.transcript,
          activePart.offset,
          activePart.offset + activePart.text.trimEnd().length,
        )
      : undefined;
    if (height === undefined) {
      onInlinePassage(passage.y + (bounds?.y ?? 0), bounds?.height);
      return;
    }
    if (!scroll.current || !content.current || !viewport.current) return;
    const view = viewport.current;
    if (!bounds && placed.current === view) return;
    placed.current = view;
    const next = bounds
      ? clipLineScrollOffset(
          passage.y + bounds.y,
          bounds.height,
          offset.current,
          view,
        )
      : passage.y - Math.max(0, (view - passage.height) / 2);
    const y = Math.max(0, Math.min(content.current - view, next));
    if (Math.abs(y - offset.current) < 1) return;
    offset.current = y;
    scroll.current.scrollTo({ y, animated: false });
  }
  useLayoutEffect(follow);

  const words = (
    <>
      {clip.previous_context?.trim() ? (
        <Text style={st.context}>{clip.previous_context}</Text>
      ) : null}
      <View
        testID="selected-passage"
        style={st.passage}
        onLayout={({ nativeEvent: { layout } }) => {
          target.current = layout;
          follow();
        }}
      >
        <Text
          selectable
          style={st.selectedText}
          onTextLayout={
            clip.timed_spans?.length
              ? ({ nativeEvent }) => {
                  lines.current = nativeEvent.lines;
                  follow();
                }
              : undefined
          }
        >
          {!clip.timed_spans?.length
            ? clip.transcript
            : parts.map(({ offset: start, spanIndex, text }) => {
                const current = spanIndex >= 0 && spanIndex === activeSpan;
                return (
                  <Text
                    key={start}
                    testID={current ? "active-clip-transcript-span" : undefined}
                    style={
                      current
                        ? st.activeSpan
                        : upcomingOffset !== undefined &&
                            start >= upcomingOffset
                          ? st.upcomingSpan
                          : undefined
                    }
                  >
                    {text}
                  </Text>
                );
              })}
        </Text>
      </View>
      {clip.next_context?.trim() ? (
        <Text style={st.context}>{clip.next_context}</Text>
      ) : null}
    </>
  );
  return (
    <ReaderFrame testID="passage-reader">
      {height === undefined ? (
        <View
          style={st.readerInner}
          onLayout={({ nativeEvent: { layout } }) =>
            onContentHeight(layout.height)
          }
        >
          {words}
        </View>
      ) : (
        <ScrollView
          ref={scroll}
          testID="clip-reader-scroll"
          style={{ maxHeight: height, flexGrow: 0 }}
          nestedScrollEnabled
          alwaysBounceVertical={false}
          onContentSizeChange={(_width, h) => {
            content.current = h;
            onContentHeight(h);
            follow();
          }}
          onLayout={({ nativeEvent: { layout } }) => {
            viewport.current = layout.height;
            follow();
          }}
          scrollEventThrottle={16}
          onScroll={({ nativeEvent }) => {
            offset.current = nativeEvent.contentOffset.y;
          }}
          onScrollBeginDrag={() => {
            manual.current = true;
          }}
          contentContainerStyle={st.readerInner}
        >
          {words}
        </ScrollView>
      )}
    </ReaderFrame>
  );
});
