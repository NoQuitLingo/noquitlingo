export const STUDY_BASKET_GROUPS = {
  lookup: true,
  sentence: true,
  unclear: true,
};

export type StudyBasketSection = keyof typeof STUDY_BASKET_GROUPS;

export type StudyBasketPresentation = {
  groups: Record<StudyBasketSection, boolean>;
  selectedKey: string | null;
  scrollTop: number;
};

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
    return {
      groups: {
        lookup: data.groups.lookup !== false,
        sentence: data.groups.sentence !== false,
        unclear: data.groups.unclear !== false,
      },
      selectedKey:
        typeof data.selectedKey === "string" ? data.selectedKey : null,
      scrollTop: Math.max(0, data.scrollTop),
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
