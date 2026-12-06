export const STUDY_BASKET_GROUPS = {
  lookup: true,
  sentence: true,
  unclear: true,
};

export type StudyBasketSection = keyof typeof STUDY_BASKET_GROUPS;

type StudyBasketScroll = {
  scrollTop: number;
  scrollAnchor: { itemKey: string; offset: number } | "bottom" | null;
};

export type StudyBasketPresentation = StudyBasketScroll & {
  groups: Record<StudyBasketSection, boolean>;
  selectedKey: string | null;
};

const STUDY_BASKET_ITEM_SELECTOR = "[data-study-basket-item-key]";

export function captureStudyBasketScroll(root: HTMLElement): StudyBasketScroll {
  const scrollTop = Math.max(0, root.scrollTop);
  if (scrollTop === 0) return { scrollTop, scrollAnchor: null };
  if (root.scrollHeight - root.clientHeight - scrollTop <= 1) {
    return { scrollTop, scrollAnchor: "bottom" };
  }

  const viewport = root.getBoundingClientRect();
  const center = (viewport.top + viewport.bottom) / 2;
  // Anchor near the middle, clear of the sticky headings. The cards are
  // ordered vertically, so only measure the few needed to find that row.
  const cards = root.querySelectorAll<HTMLElement>(STUDY_BASKET_ITEM_SELECTOR);
  let low = 0;
  let high = cards.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (cards[middle].getBoundingClientRect().bottom <= center) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  const card = cards[low];
  const itemKey = card?.dataset.studyBasketItemKey;
  const cardTop = card?.getBoundingClientRect().top;
  return {
    scrollTop,
    scrollAnchor:
      itemKey && cardTop !== undefined && cardTop < viewport.bottom
        ? { itemKey, offset: cardTop - viewport.top }
        : null,
  };
}

export function restoreStudyBasketScroll(
  root: HTMLElement,
  { scrollTop, scrollAnchor }: StudyBasketScroll,
): void {
  if (scrollAnchor === "bottom") {
    if (root.scrollHeight - root.clientHeight - root.scrollTop > 1) {
      root.scrollTop = root.scrollHeight;
    }
    return;
  }
  if (scrollAnchor) {
    const card = root.querySelector<HTMLElement>(
      `[data-study-basket-item-key="${CSS.escape(scrollAnchor.itemKey)}"]`,
    );
    if (card) {
      const delta =
        card.getBoundingClientRect().top -
        root.getBoundingClientRect().top -
        scrollAnchor.offset;
      if (Math.abs(delta) > 1) root.scrollTop += delta;
      return;
    }
  }
  root.scrollTop = scrollTop;
}

/** Use the account-storage suffix so account deletion can retire this view. */
export function studyBasketPresentationKey(
  scope: string | null,
  resource: { sourceType: string; contentId: string } | null,
) {
  return scope && resource
    ? `lumoralingo:study-basket-view:v1:${encodeURIComponent(JSON.stringify(resource))}::${encodeURIComponent(scope)}`
    : undefined;
}

export function readStudyBasketPresentation(
  key: string | undefined,
): StudyBasketPresentation | null {
  if (!key) return null;
  try {
    const data = JSON.parse(window.localStorage.getItem(key) ?? "null");
    if (!data || !Number.isFinite(data.scrollTop) || !data.groups) return null;
    const anchor = data.scrollAnchor;
    return {
      groups: {
        lookup: data.groups.lookup !== false,
        sentence: data.groups.sentence !== false,
        unclear: data.groups.unclear !== false,
      },
      selectedKey:
        typeof data.selectedKey === "string" ? data.selectedKey : null,
      scrollTop: Math.max(0, data.scrollTop),
      scrollAnchor:
        anchor === "bottom" ||
        (typeof anchor?.itemKey === "string" && Number.isFinite(anchor.offset))
          ? anchor
          : null,
    };
  } catch {
    return null;
  }
}

export function writeStudyBasketPresentation(
  key: string,
  view: StudyBasketPresentation,
) {
  try {
    window.localStorage.setItem(key, JSON.stringify(view));
  } catch {
    // Private view preferences must not interrupt playback or study.
  }
}
