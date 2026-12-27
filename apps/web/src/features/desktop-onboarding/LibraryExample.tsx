import { useState } from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import { LibraryCollectionFilter } from "../../components/library/LibraryCollectionFilter";
import { SourceCollectionOrganizer } from "../../views/sourceLibrary/LibraryCollectionOrganizer";
import type { libraryCollectionAI } from "../../api/libraryCollectionAI";
import rain from "./artwork/rain.svg";
import station from "./artwork/station.svg";

const titles = ["A Rainy Morning", "The Last Train", "Notes from the Coast"];
const books = titles.map((title, index) => ({
  title,
  item_id: String(index),
  author: index === 2 ? "Oscar Lane" : "Emma West",
  source_format: "epub",
  language: "en",
}));
// Authored English sample results, paired with the fixed book inventory.
const samples = [
  ["Everyday stories", "Short stories about chance meetings and daily life."],
  ["Travel writing", "Journeys, places and observations from the road."],
];
const collections = [books.slice(0, 2), books.slice(2)].map((items, index) => ({
  title: samples[index][0],
  summary: samples[index][1],
  items,
  candidate_key: String(index),
  item_count: items.length,
  item_ids: items.map((book) => book.item_id),
}));
const inventory = {
  schema_version: "1.0",
  source_id: "lesson",
  inventory_fingerprint: "local",
};
const localOrganizer: typeof libraryCollectionAI = {
  async preview({ instruction }) {
    return { ...inventory, instruction, collections };
  },
  async apply() {
    return {
      ...inventory,
      unclassified_item_count: 0,
      classification_status: { status: "completed", pending_item_count: 0 },
      collections: collections.map((group, i) => ({
        origin: "intent_llm",
        pinned_home: false,
        collection_db_id: i + 1,
        collection_key: group.candidate_key,
        title: group.title,
        summary: group.summary,
        item_count: group.item_count,
        match_rules: { item_ids: group.item_ids },
      })),
    };
  },
  async previewPending() {
    throw new Error("No new books in this lesson");
  },
  async applyPending() {
    throw new Error("No new books in this lesson");
  },
};
const filters = collections.map((group) => ({
  label: group.title,
  key: group.candidate_key,
  count: group.item_count,
  matchRules: { item_ids: group.item_ids },
}));

export function LibraryExample() {
  const { t } = useI18n();
  const [applied, setApplied] = useState(false);
  const [key, select] = useState<string | null>(null);
  const visible =
    collections.find((group) => group.candidate_key === key)?.items ?? books;
  return (
    <>
      <h2 className="mb-5 font-serif text-4xl font-semibold">
        {t("sources:library.title")}
      </h2>
      <LibraryCollectionFilter
        activeCollectionKey={key}
        onSelect={select}
        options={applied ? filters : []}
        itemCount={books.length}
        action={
          <SourceCollectionOrganizer
            source={{
              source_type: "reading",
              source_id: "lesson",
              source_db_id: 0,
              title: t("sources:library.title"),
              item_count: books.length,
              items: [],
            }}
            client={localOrganizer}
            request={async () => true}
            canUse={() => true}
            onApplied={() => {
              setApplied(true);
              select(null);
            }}
          />
        }
      />
      <p className="mb-8 text-sm text-text-secondary">
        {t(
          applied
            ? "settings:aiConsent.demo.libraryFilterHint"
            : "settings:aiConsent.demo.libraryHint",
        )}
      </p>
      <div
        className="grid grid-cols-2 gap-6 sm:grid-cols-3 lg:grid-cols-4"
        dir="ltr"
        lang="en"
      >
        {visible.map((book) => (
          <article key={book.item_id}>
            <div className="flex aspect-[2/3] flex-col justify-between overflow-hidden rounded-lg bg-action-primary-bg text-action-primary-fg shadow-md">
              <p className="px-5 pt-6 font-serif text-2xl font-semibold">
                {book.title}
              </p>
              {book.item_id === "2" ? (
                <p className="px-5 pb-6 font-serif text-xl">{book.author}</p>
              ) : (
                <img
                  alt=""
                  src={book.item_id === "0" ? rain : station}
                  className="w-full object-cover"
                />
              )}
            </div>
            <h3 className="mt-3 font-semibold">{book.title}</h3>
            <p className="text-sm text-text-secondary">{book.author}</p>
          </article>
        ))}
      </div>
    </>
  );
}
