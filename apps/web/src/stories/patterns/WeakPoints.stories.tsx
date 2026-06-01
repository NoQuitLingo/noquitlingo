import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import type {
  UnfamiliarItem,
  UnfamiliarItemType,
  UnfamiliarSortType,
} from "../../api/client";
import {
  WeakPointsSurface,
  type WeakPointsOpenMenu,
} from "../../views/WeakPointsView";

const meta = {
  title: "Patterns/Web/Weak Points",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const fixtureItems: UnfamiliarItem[] = [
  {
    text: "ambivalent",
    item_type: "word",
    encounter_count: 9,
    last_seen_at: "2026-05-29T12:00:00Z",
    source_types: ["sentence-study", "reading", "review"],
    in_review_queue: true,
    next_review_at: "2026-06-02T09:30:00Z",
    review_repetition: 3,
    difficulty_score: 0.84,
    proficiency_status: "learning",
    exposure_count: 12,
    huh_count: 4,
    sample_contexts: [
      {
        source_type: "epub",
        source_id: "reading:modern-essays/chapter-04",
        seen_at: "2026-05-29T12:00:00Z",
        context_sentence:
          "She felt ambivalent about the offer: the role promised more responsibility and a wider audience, but it also meant leaving the team that had helped her build confidence over the past year.",
      },
      {
        source_type: "review",
        source_id: "weak-points-drill",
        seen_at: "2026-05-28T15:10:00Z",
        context_sentence:
          "His ambivalent answer made the interviewer ask a follow-up question.",
      },
    ],
  },
  {
    text: "come to terms with",
    item_type: "phrase",
    encounter_count: 5,
    last_seen_at: "2026-05-30T07:45:00Z",
    source_types: ["podcast", "reading"],
    in_review_queue: false,
    next_review_at: null,
    review_repetition: 0,
    difficulty_score: 0.62,
    proficiency_status: "unfamiliar",
    exposure_count: 6,
    huh_count: 3,
    sample_contexts: [
      {
        source_type: "podcast",
        source_id: "science-weekly:s2e8",
        seen_at: "2026-05-30T07:45:00Z",
        context_sentence:
          "The researchers had to come to terms with the fact that their first hypothesis explained only part of the data.",
      },
    ],
  },
  {
    text: "subtle",
    item_type: "word",
    encounter_count: 14,
    last_seen_at: "2026-05-27T18:20:00Z",
    source_types: ["reading", "dictionary"],
    in_review_queue: true,
    next_review_at: "2026-06-01T18:20:00Z",
    review_repetition: 5,
    difficulty_score: 0.31,
    proficiency_status: "mastered",
    exposure_count: 18,
    huh_count: 1,
    sample_contexts: [],
  },
];

const itemKey = (item: UnfamiliarItem) => `${item.item_type}:${item.text}`;

const StatefulSurface = ({
  items,
  loading = false,
  loadingMore = false,
  error = null,
  hasMore = false,
  initialExpandedItems = [],
  query: initialQuery = "",
}: {
  items: UnfamiliarItem[];
  loading?: boolean;
  loadingMore?: boolean;
  error?: string | null;
  hasMore?: boolean;
  initialExpandedItems?: string[];
  query?: string;
}) => {
  const [query, setQuery] = useState(initialQuery);
  const [typeFilter, setTypeFilter] = useState<UnfamiliarItemType>("all");
  const [sort, setSort] = useState<UnfamiliarSortType>("recent");
  const [openMenu, setOpenMenu] = useState<WeakPointsOpenMenu>(null);
  const [expandedItems, setExpandedItems] = useState(
    () => new Set(initialExpandedItems),
  );
  const [expandedContexts, setExpandedContexts] = useState<Set<string>>(
    new Set(),
  );

  const toggleItemExpanded = (key: string) => {
    setExpandedItems((current) => {
      const next = new Set(current);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  return (
    <WeakPointsSurface
      loading={loading}
      loadingMore={loadingMore}
      error={error}
      items={items}
      total={loading ? 0 : Math.max(items.length, 18)}
      hasMore={hasMore}
      typeFilter={typeFilter}
      sort={sort}
      query={query}
      openMenu={openMenu}
      expandedItems={expandedItems}
      expandedContexts={expandedContexts}
      onBack={() => {}}
      onQueryChange={setQuery}
      onTypeFilterChange={setTypeFilter}
      onSortChange={setSort}
      onOpenMenuChange={setOpenMenu}
      onToggleItemExpanded={toggleItemExpanded}
      onToggleContextExpanded={(contextKey) => {
        setExpandedContexts((current) => {
          const next = new Set(current);
          if (next.has(contextKey)) {
            next.delete(contextKey);
          } else {
            next.add(contextKey);
          }
          return next;
        });
      }}
      onToggleExpandAll={() => {
        const allExpanded =
          items.length > 0 &&
          items.every((item) => expandedItems.has(itemKey(item)));
        setExpandedItems(
          allExpanded ? new Set() : new Set(items.map((item) => itemKey(item))),
        );
      }}
      onLoadMore={() => {}}
    />
  );
};

export const MixedWeakPoints: Story = {
  render: () => (
    <StatefulSurface
      items={fixtureItems}
      hasMore
      initialExpandedItems={[itemKey(fixtureItems[0])]}
    />
  ),
};

export const FilteredEmptyState: Story = {
  render: () => <StatefulSurface items={[]} query="already mastered" />,
};

export const LoadingState: Story = {
  render: () => <StatefulSurface items={[]} loading />,
};

export const ErrorState: Story = {
  render: () => (
    <StatefulSurface
      items={[]}
      error="Failed to load weak points. Please refresh."
    />
  ),
};

export const MobileMixedWeakPoints: Story = {
  parameters: {
    viewport: { defaultViewport: "mobile1" },
  },
  render: () => (
    <StatefulSurface
      items={fixtureItems}
      initialExpandedItems={[itemKey(fixtureItems[1])]}
    />
  ),
};
