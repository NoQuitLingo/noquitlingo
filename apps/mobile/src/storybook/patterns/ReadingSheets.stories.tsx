import type { EpubTocItem } from "@lumoralingo/shared";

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

export const LookupSheetWithItems = {
  render: () => (
    <ReadingLookupSheet
      visible
      items={lookupItems}
      loadFailed={false}
      onClose={() => {}}
      onJumpToSentence={() => {}}
      onDeleteItem={() => {}}
    />
  ),
};

export const LookupSheetEmpty = {
  render: () => (
    <ReadingLookupSheet
      visible
      items={[]}
      loadFailed={false}
      onClose={() => {}}
      onJumpToSentence={() => {}}
      onDeleteItem={() => {}}
    />
  ),
};

export const LookupSheetLoadFailed = {
  render: () => (
    <ReadingLookupSheet
      visible
      items={[]}
      loadFailed
      onClose={() => {}}
      onJumpToSentence={() => {}}
      onDeleteItem={() => {}}
    />
  ),
};

export const TocSheetNested = {
  render: () => (
    <ReadingTocSheet
      visible
      toc={toc}
      currentSourceId="chapter-2"
      onClose={() => {}}
      onSelectSourceId={() => {}}
    />
  ),
};

export const TocSheetEmpty = {
  render: () => (
    <ReadingTocSheet
      visible
      toc={[]}
      currentSourceId="chapter-0"
      onClose={() => {}}
      onSelectSourceId={() => {}}
    />
  ),
};
