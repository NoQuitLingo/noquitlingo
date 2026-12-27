import type { EpubTocItem } from "@noquitlingo/shared";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { ReadingLookupSheet } from "../../features/reading/native/ReadingLookupSheet";
import { ReadingTocSheet } from "../../features/reading/native/ReadingTocSheet";
import type { ReadingLookupItem } from "../../features/reading/lookupItems";

const meta = {
  title: "Patterns/Mobile/Reading Sheets",
};

export default meta;

const lookupItems: ReadingLookupItem[] = [
  {
    key: "attention::0",
    text: "pay close attention",
    sentence: "Careful listeners pay close attention to weak forms.",
    sentenceIndex: 0,
    sourceId: "chapter-1",
    createdAt: "2026-05-31T10:00:00Z",
    count: 2,
  },
  {
    key: "infer::1",
    text: "infer",
    sentence: "They learn to infer meaning from context.",
    sentenceIndex: 1,
    sourceId: "chapter-1",
    createdAt: "2026-05-31T10:02:00Z",
    count: 1,
  },
];

const toc: EpubTocItem[] = [
  {
    id: "part-1",
    title: "Part One",
    source_id: "chapter-1",
    children: [
      { id: "chapter-1", title: "1. First Signals", source_id: "chapter-1" },
      { id: "chapter-2", title: "2. Connected Speech", source_id: "chapter-2" },
      { id: "appendix", title: "Appendix", source_id: null },
    ],
  },
];

function ReopenSheetButton({
  label,
  onPress,
  testID,
}: {
  label: string;
  onPress: () => void;
  testID: string;
}) {
  return (
    <View className="items-start bg-surface-canvas p-4">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        className="rounded-xl bg-action-primary-bg px-4 py-3"
        onPress={onPress}
        testID={testID}
      >
        <Text className="text-text-inverse text-sm font-semibold">{label}</Text>
      </Pressable>
    </View>
  );
}

function LookupSheetStory({
  items,
  loadFailed,
}: {
  items: ReadingLookupItem[];
  loadFailed: boolean;
}) {
  const [visible, setVisible] = useState(true);

  return (
    <View className="gap-3">
      <ReadingLookupSheet
        visible={visible}
        items={items}
        loadFailed={loadFailed}
        onClose={() => setVisible(false)}
        onJumpToSentence={() => setVisible(false)}
        onDeleteItem={() => {}}
      />
      {!visible ? (
        <ReopenSheetButton
          label="Reopen lookup sheet"
          onPress={() => setVisible(true)}
          testID="lookup-reopen"
        />
      ) : null}
    </View>
  );
}

function TocSheetStory({
  currentSourceId,
  toc,
}: {
  currentSourceId: string;
  toc: EpubTocItem[];
}) {
  const [visible, setVisible] = useState(true);

  return (
    <View className="gap-3">
      <ReadingTocSheet
        visible={visible}
        toc={toc}
        currentSourceId={currentSourceId}
        onClose={() => setVisible(false)}
        onSelectSourceId={() => setVisible(false)}
      />
      {!visible ? (
        <ReopenSheetButton
          label="Reopen table of contents"
          onPress={() => setVisible(true)}
          testID="toc-reopen"
        />
      ) : null}
    </View>
  );
}

export const LookupSheetWithItems = {
  render: () => <LookupSheetStory items={lookupItems} loadFailed={false} />,
};

export const LookupSheetEmpty = {
  render: () => <LookupSheetStory items={[]} loadFailed={false} />,
};

export const LookupSheetLoadFailed = {
  render: () => <LookupSheetStory items={[]} loadFailed />,
};

export const TocSheetNested = {
  render: () => <TocSheetStory toc={toc} currentSourceId="chapter-2" />,
};

export const TocSheetEmpty = {
  render: () => <TocSheetStory toc={[]} currentSourceId="chapter-0" />,
};

export const LookupSheetWithItemsDark = {
  ...LookupSheetWithItems,
  parameters: { theme: "dark" },
};
export const LookupSheetEmptyDark = {
  ...LookupSheetEmpty,
  parameters: { theme: "dark" },
};
export const LookupSheetLoadFailedDark = {
  ...LookupSheetLoadFailed,
  parameters: { theme: "dark" },
};
export const TocSheetNestedDark = {
  ...TocSheetNested,
  parameters: { theme: "dark" },
};
export const TocSheetEmptyDark = {
  ...TocSheetEmpty,
  parameters: { theme: "dark" },
};
