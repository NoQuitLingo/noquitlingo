import type { EpubTocItem } from "@lumoralingo/shared";
import { useState } from "react";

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

function LookupSheetStory({
  items,
  loadFailed,
}: {
  items: ReadingLookupItem[];
  loadFailed: boolean;
}) {
  const [visible, setVisible] = useState(true);

  return (
    <ReadingLookupSheet
      visible={visible}
      items={items}
      loadFailed={loadFailed}
      onClose={() => setVisible(false)}
      onJumpToSentence={() => setVisible(false)}
      onDeleteItem={() => {}}
    />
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
    <ReadingTocSheet
      visible={visible}
      toc={toc}
      currentSourceId={currentSourceId}
      onClose={() => setVisible(false)}
      onSelectSourceId={() => setVisible(false)}
    />
  );
}

export const LookupSheetWithItems = {
  render: () => (
    <LookupSheetStory items={lookupItems} loadFailed={false} />
  ),
};

export const LookupSheetEmpty = {
  render: () => (
    <LookupSheetStory items={[]} loadFailed={false} />
  ),
};

export const LookupSheetLoadFailed = {
  render: () => (
    <LookupSheetStory items={[]} loadFailed />
  ),
};

export const TocSheetNested = {
  render: () => (
    <TocSheetStory toc={toc} currentSourceId="chapter-2" />
  ),
};

export const TocSheetEmpty = {
  render: () => (
    <TocSheetStory toc={[]} currentSourceId="chapter-0" />
  ),
};
