// Story-only controller for the existing Unified/Podcast intensive components.
import { useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { Bookmark, ListChecks, ListMusic, X } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  IconButton,
  MobileTopHeader,
  NativeBottomSheet,
} from "../../components/ui";
import { CompactHeaderButton } from "../../components/ui/CompactHeaderButton";
import { PodcastTranscriptVisibilityButton } from "../../features/player/PodcastTranscriptVisibilityButton";
import {
  PodcastMarkButton,
  UnifiedPlayerPlayButton,
} from "../../features/player/UnifiedPlayerPrimaryControls";
import {
  StudyBasketDrawerContent,
  UnifiedPlayerSegmentRow,
} from "../../features/player/UnifiedPlayerPanels";
import { PlaybackSeekBar } from "../../features/player/PlaybackSeekBar";
import {
  PodcastPlaybackTransport,
  PodcastSkipButton,
} from "../../features/podcast/PodcastListenLayout";
import type {
  SegmentItem,
  UnclearMark,
} from "../../features/player/unifiedPlayerTypes";
import {
  createThemedStyles,
  useMobileTheme,
  useThemedStyles,
} from "../../theme";
const segments: SegmentItem[] = [
  "You don't know about me without you have read a book by the name of The Adventures of Tom Sawyer; but that ain't no matter.",
  "That book was made by Mr. Mark Twain, and he told the truth, mainly.",
  "There was things which he stretched, but mainly he told the truth.",
].map((text, i) => ({
  id: String(i),
  text,
  segmentIndex: i,
  startTime: i * 12,
  endTime: (i + 1) * 12,
}));
const emptyHighlights = new Set<string>();
export function AudiobookIntensivePreview({
  chapter,
  chapterTitle,
  onBack,
  onOpenChapters,
}: {
  chapter: number;
  chapterTitle: string;
  onBack: () => void;
  onOpenChapters: () => void;
}) {
  const s = useThemedStyles(styles);
  const { colors } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const [visibility, setVisibility] = useState<"mask" | "show">("mask");
  const [selected, setSelected] = useState(1);
  const [revealed, setRevealed] = useState(new Set<string>());
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(15);
  const [basket, setBasket] = useState(false);
  const [bookmarks, setBookmarks] = useState<SegmentItem[]>([]);
  const [marks, setMarks] = useState<UnclearMark[]>([]);
  const toggleBookmark = (segment: SegmentItem) =>
    setBookmarks((items) =>
      items.some((v) => v.id === segment.id)
        ? items.filter((v) => v.id !== segment.id)
        : [...items, segment],
    );
  const focus = (segment: SegmentItem) => {
    setPosition(segment.startTime);
    setSelected(segment.segmentIndex);
    setRevealed((items) => new Set([...items, segment.id]));
  };
  const reveal = (segment: SegmentItem) => {
    setRevealed((items) => new Set([...items, segment.id]));
  };
  return (
    <View style={s.root}>
      <MobileTopHeader
        title={`Chapter ${chapter} · ${chapterTitle}`}
        onBack={onBack}
        rightSlot={
          <View style={s.actions}>
            <CompactHeaderButton
              accessibilityLabel="Chapters"
              onPress={onOpenChapters}
              variant="icon"
            >
              <ListMusic size={20} color={colors.text.primary} />
            </CompactHeaderButton>
            <PodcastTranscriptVisibilityButton
              value={visibility}
              onChange={(value) => {
                setVisibility(value);
                setRevealed(new Set());
              }}
            />
          </View>
        }
      />
      <Text style={s.subtitle}>Adventures of Huckleberry Finn</Text>
      <ScrollView style={s.flex} contentContainerStyle={s.transcript}>
        {segments.map((segment) => (
          <UnifiedPlayerSegmentRow
            key={segment.id}
            segment={segment}
            selected={selected === segment.segmentIndex}
            playbackActive={selected === segment.segmentIndex}
            isBookmarked={bookmarks.some((v) => v.id === segment.id)}
            wordbookHighlights={emptyHighlights}
            transcriptVisibility={visibility}
            transcriptRevealed={revealed.has(segment.id)}
            onPress={reveal}
            onToggleBookmark={
              visibility === "show" || revealed.has(segment.id)
                ? toggleBookmark
                : undefined
            }
          />
        ))}
      </ScrollView>
      <View style={[s.footer, { paddingBottom: Math.max(12, insets.bottom) }]}>
        <View style={s.actions}>
          <PodcastMarkButton
            onPress={() => {
              const segment = segments[selected];
              setMarks((items) => [
                ...items.filter((v) => v.id !== segment.id),
                {
                  id: segment.id,
                  text: segment.text,
                  markTime: position,
                  sentenceIndex: selected,
                },
              ]);
              setPosition(Math.max(0, position - 4));
            }}
          />
          <IconButton
            accessibilityLabel="Save current sentence"
            icon={
              <Bookmark
                size={18}
                color={colors.text.primary}
                fill={
                  bookmarks.some((v) => v.id === segments[selected].id)
                    ? colors.text.primary
                    : "none"
                }
              />
            }
            onPress={() => toggleBookmark(segments[selected])}
            style={s.icon}
          />
          <IconButton
            accessibilityLabel="Study Basket"
            icon={<ListChecks size={18} color={colors.text.primary} />}
            onPress={() => setBasket(true)}
            style={s.icon}
          />
        </View>
        <PlaybackSeekBar
          accessibilityLabel="Chapter position"
          durationMillis={655000}
          positionMillis={position * 1000}
          onSeek={(value) => setPosition(Math.floor(value / 1000))}
          testIDPrefix="audiobook-intensive-preview"
        />
        <PodcastPlaybackTransport fitWidth>
          <PodcastSkipButton
            direction="back"
            label="Rewind 15 seconds"
            onPress={() => setPosition(Math.max(0, position - 15))}
          />
          <UnifiedPlayerPlayButton
            isPlaying={playing}
            isBusy={false}
            disabled={false}
            onPress={() => setPlaying(!playing)}
          />
          <PodcastSkipButton
            direction="forward"
            label="Forward 15 seconds"
            onPress={() => setPosition(Math.min(655, position + 15))}
          />
        </PodcastPlaybackTransport>
      </View>
      <NativeBottomSheet
        visible={basket}
        onDismiss={() => setBasket(false)}
        maxDynamicHeightRatio={0.85}
      >
        <View style={s.sheetHeader}>
          <Text style={s.title}>Study Basket · Chapter {chapter}</Text>
          <IconButton
            accessibilityLabel="Close Study Basket"
            icon={<X size={20} color={colors.text.primary} />}
            onPress={() => setBasket(false)}
          />
        </View>
        <ScrollView
          contentContainerStyle={[
            s.transcript,
            { paddingBottom: Math.max(24, insets.bottom) },
          ]}
        >
          <StudyBasketDrawerContent
            transcriptVisibility={visibility}
            lookupItems={[]}
            bookmarkedSentences={bookmarks}
            unclearMarks={marks}
            onFocusLookup={() => {}}
            onRemoveLookup={() => {}}
            onFocusBookmark={(item) => {
              focus(segments[item.segmentIndex]);
              setBasket(false);
            }}
            onRemoveBookmark={(id) =>
              setBookmarks(bookmarks.filter((v) => v.id !== id))
            }
            onPlayUnclearMark={(item) => {
              setPosition(item.markTime);
              setBasket(false);
            }}
            onRemoveUnclearMark={(id) =>
              setMarks(marks.filter((v) => v.id !== id))
            }
          />
        </ScrollView>
      </NativeBottomSheet>
    </View>
  );
}
const styles = createThemedStyles(({ colors }) => ({
  root: { flex: 1, backgroundColor: colors.surface.canvas },
  flex: { flex: 1 },
  subtitle: { color: colors.text.secondary, fontSize: 11, padding: 12 },
  transcript: { padding: 12 },
  footer: {
    backgroundColor: colors.surface.card,
    borderTopWidth: 1,
    borderColor: colors.border.default,
    padding: 12,
    gap: 8,
  },
  actions: { flexDirection: "row", alignItems: "center", gap: 8 },
  icon: { height: 44, width: 44 },
  sheetHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingBottom: 12,
  },
  title: { color: colors.text.primary, fontSize: 16, fontWeight: "600" },
}));
