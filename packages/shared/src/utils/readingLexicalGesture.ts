export const READING_DOUBLE_ACTIVATION_MS = 400;

export interface ReadingLexicalActivation {
  /** Occurrence identity, not just the lexical text. */
  key: string;
  highlighted: boolean;
  /** Browser click.detail distinguishes a new click sequence from a double. */
  isContinuation?: boolean;
  single: () => void;
  markKnown: () => void;
}

/** Freeze eligibility at the first activation, before a quick mark can repaint.
 * Only highlighted singles wait; ordinary lookup/quick marking stays immediate.
 * Platform adapters must submit one activation per completed pointer gesture.
 */
export function createReadingLexicalGesture() {
  let pending: ReadingLexicalActivation | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const cancel = () => {
    clearTimeout(timer);
    timer = undefined;
    pending = null;
  };

  return {
    cancel,
    activate(input: ReadingLexicalActivation) {
      if (pending?.key === input.key && input.isContinuation !== false) {
        const first = pending;
        cancel();
        if (first.highlighted) first.markKnown();
        return;
      }
      const previous = pending;
      cancel();
      if (previous?.highlighted) previous.single();
      pending = input;
      timer = setTimeout(() => {
        const first = pending;
        cancel();
        if (first?.highlighted) first.single();
      }, READING_DOUBLE_ACTIVATION_MS);
      if (!input.highlighted) input.single();
    },
  };
}
