// Managed Turnstile's documented sizes. The compact height also fits older
// challenge documents, which don't advertise their layout.
export const TURNSTILE_NORMAL_WIDTH = 300;
export const TURNSTILE_HEIGHT = { normal: 65, compact: 140 } as const;
export const TURNSTILE_LAYOUT_MESSAGE =
  "lumoralingo.registration-challenge-layout";
