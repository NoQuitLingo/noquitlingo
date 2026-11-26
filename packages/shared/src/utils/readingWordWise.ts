import {
  isUsageErrorCode,
  type WordWiseClient,
  type WordWiseTarget,
} from "@lumoralingo/api";
import {
  isReadingLookupEligible,
  normalizeReadingLookupText,
} from "./readingLookup";

export interface ReadingWordWiseHint {
  key: string;
  term: string;
  status: "pending" | "loading" | "ready" | "unavailable" | "error" | "denied";
  gloss?: string;
}

const EMPTY_HINTS: readonly ReadingWordWiseHint[] = [];
const MAX_CACHE_ENTRIES = 256;
const BATCH_SIZE = 8;

export function buildWordWiseTarget(term: string, sentence: string) {
  return buildTargetFromNormalizedSentence(
    term,
    sentence.replace(/\s+/gu, " ").trim(),
  );
}

function buildTargetFromNormalizedSentence(term: string, text: string) {
  const normalizedTerm = normalizeReadingLookupText(term);
  if (
    !isReadingLookupEligible(normalizedTerm) ||
    normalizedTerm.length > 160 ||
    !text
  )
    return null;
  const position = text.toLowerCase().indexOf(normalizedTerm);
  // Keep the clicked target in long sentences, rather than always sending the
  // sentence prefix. Offsets here are only context slicing, not saved locators.
  const start = Math.max(0, Math.min(text.length - 280, position - 100));
  const context = text.slice(start, start + 280);
  return {
    term: normalizedTerm,
    context,
    key: JSON.stringify([normalizedTerm, context]),
  };
}

type Registration = {
  sentence: string;
  terms: readonly string[];
  /** Rendered, unhighlighted detected collocations; automatic hints are opt-in. */
  collocationTerms?: readonly string[];
  sentenceIndex?: number;
  visible: boolean;
};

type PreparedTarget = NonNullable<ReturnType<typeof buildWordWiseTarget>>;
type PreparedRegistration = Registration & {
  targets: PreparedTarget[];
  collocationTargets: PreparedTarget[];
};

/** One owner per Reading source/account. No UI, persistence or learning writes. */
export function createReadingWordWise(
  client: WordWiseClient,
  onUsageDenied?: (error: unknown, automatic: boolean) => void,
  onFailure?: () => void,
) {
  const registrations = new Map<symbol, PreparedRegistration>();
  const manual = new Map<string, Map<string, PreparedTarget>>();
  const outcomes = new Map<string, ReadingWordWiseHint>();
  const presented = new Set<string>();
  const explicit = new Set<string>();
  const snapshots = new Map<string, readonly ReadingWordWiseHint[]>();
  const listeners = new Map<string, Set<() => void>>();
  let visibleRange: { start: number; end: number } | null = null;
  let autoEnabled = false;
  let includeUnhighlightedCollocations = false;
  let active = false;
  let paused = false;
  let usageDenied = false;
  let automaticDenialReported = false;
  let failureReported = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let flight: AbortController | null = null;
  let demand: PreparedTarget[] = [];

  const isVisible = (row: Registration) =>
    row.sentenceIndex === undefined
      ? row.visible
      : visibleRange !== null &&
        row.sentenceIndex >= visibleRange.start &&
        row.sentenceIndex <= visibleRange.end;

  function clearTimer() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }

  function schedule() {
    if (!active || paused || flight || timer !== undefined || !demand.length)
      return;
    timer = setTimeout(() => {
      timer = undefined;
      void pump();
    }, 180);
  }

  function refresh() {
    const rows = new Map<string, Map<string, ReadingWordWiseHint>>();
    const wanted = new Map<string, PreparedTarget>();
    const priority = new Set<string>();
    for (const row of registrations.values()) {
      const selected = manual.get(row.sentence);
      const automaticTargets = includeUnhighlightedCollocations
        ? [...row.targets, ...row.collocationTargets]
        : row.targets;
      if (autoEnabled && active && !paused && !usageDenied && isVisible(row)) {
        for (const target of automaticTargets) presented.add(target.key);
      }
      // Do not mount off-screen placeholders on enable. Once presented, retain
      // the footer while scrolling so its paragraph does not collapse behind us.
      const targets = new Map(
        [
          ...(autoEnabled
            ? automaticTargets.filter((target) => presented.has(target.key))
            : []),
          ...(selected?.values() || []),
        ].map((target) => [target.key, target]),
      );
      const hints =
        rows.get(row.sentence) || new Map<string, ReadingWordWiseHint>();
      rows.set(row.sentence, hints);
      for (const target of targets.values()) {
        let hint = outcomes.get(target.key);
        if (
          hint?.status === "denied" ||
          (usageDenied && hint?.status !== "ready" && !explicit.has(target.key))
        )
          continue;
        if (!hint) {
          hint = { key: target.key, term: target.term, status: "pending" };
          outcomes.set(target.key, hint);
        }
        hints.set(target.key, hint);
        if (isVisible(row) && hint.status === "pending") {
          wanted.set(target.key, target);
          if (selected?.has(target.term)) priority.add(target.key);
        }
      }
    }
    demand = [...wanted.values()].sort(
      (a, b) => Number(priority.has(b.key)) - Number(priority.has(a.key)),
    );
    for (const sentence of new Set([...snapshots.keys(), ...rows.keys()])) {
      const next = [...(rows.get(sentence)?.values() || [])];
      const previous = snapshots.get(sentence) || EMPTY_HINTS;
      if (
        next.length === previous.length &&
        next.every((hint, index) => hint === previous[index])
      )
        continue;
      if (next.length) snapshots.set(sentence, next);
      else snapshots.delete(sentence);
      listeners.get(sentence)?.forEach((listener) => listener());
    }
    // Retain visible/mounted hints; evict old, unmounted contexts first. The
    // mounted list itself is bounded by each platform's renderer.
    const retained = new Set(
      [...rows.values()].flatMap((row) => [...row.keys()]),
    );
    for (const key of outcomes.keys()) {
      if (outcomes.size <= MAX_CACHE_ENTRIES) break;
      if (!retained.has(key)) {
        outcomes.delete(key);
        presented.delete(key);
        explicit.delete(key);
      }
    }
    if (!demand.length) clearTimer();
    schedule();
  }

  async function pump() {
    if (!active || paused || flight) return;
    const batch = demand.slice(0, BATCH_SIZE);
    if (!batch.length) return;
    const automatic = !batch.some((target) => explicit.has(target.key));
    const controller = new AbortController();
    flight = controller;
    for (const target of batch) {
      outcomes.set(target.key, {
        key: target.key,
        term: target.term,
        status: "loading",
      });
    }
    refresh();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    let failed = false;
    try {
      const items: WordWiseTarget[] = batch.map((target, index) => ({
        id: String(index),
        term: target.term,
        context: target.context,
      }));
      const response = await Promise.race([
        client(items, controller.signal),
        new Promise<never>((_resolve, reject) => {
          onAbort = () => reject(new Error("WordWise request cancelled"));
          controller.signal.addEventListener("abort", onAbort, { once: true });
          timeout = setTimeout(() => controller.abort(), 30_000);
        }),
      ]);
      if (flight !== controller || !active) return;
      batch.forEach((target, index) => {
        const result = response.items?.find(
          (item) => item.id === String(index),
        );
        // Treat a malformed/partial response as retryable, never successful
        // empty text. Provider strings are content only, never product errors.
        const gloss = result?.gloss?.trim();
        const ready =
          result?.status === "ready" &&
          !!gloss &&
          gloss.length <= 80 &&
          /^[A-Za-z]+(?:['’\-][A-Za-z]+)*(?: [A-Za-z]+(?:['’\-][A-Za-z]+)*)*$/u.test(
            gloss,
          );
        const status = ready
          ? "ready"
          : result?.status === "unavailable"
            ? "unavailable"
            : "error";
        if (status === "error") failed = true;
        outcomes.set(target.key, {
          key: target.key,
          term: target.term,
          status,
          ...(ready ? { gloss } : {}),
        });
      });
    } catch (error) {
      if (flight !== controller || !active) return;
      const denied = isUsageErrorCode(
        (error as { code?: unknown } | null)?.code,
      );
      if (denied) usageDenied = true;
      else failed = true;
      batch.forEach((target) =>
        outcomes.set(target.key, {
          key: target.key,
          term: target.term,
          status: denied ? "denied" : "error",
        }),
      );
      if (denied && (!automatic || !automaticDenialReported)) {
        if (automatic) automaticDenialReported = true;
        onUsageDenied?.(error, automatic);
      }
    } finally {
      for (const target of batch) explicit.delete(target.key);
      if (timeout !== undefined) clearTimeout(timeout);
      if (onAbort) controller.signal.removeEventListener("abort", onAbort);
      if (flight === controller) {
        flight = null;
        refresh();
        if (failed && !failureReported) {
          failureReported = true;
          onFailure?.();
        }
      }
    }
  }

  return {
    register(owner: symbol, registration: Registration) {
      const text = registration.sentence.replace(/\s+/gu, " ").trim();
      const prepare = (terms: readonly string[]) =>
        [...new Set(terms)].flatMap((term) => {
          const target = buildTargetFromNormalizedSentence(term, text);
          return target ? [target] : [];
        });
      registrations.set(owner, {
        ...registration,
        targets: prepare(registration.terms),
        collocationTargets: prepare(registration.collocationTerms || []),
      });
      refresh();
      return () => {
        registrations.delete(owner);
        refresh();
      };
    },
    unregister(owner: symbol) {
      registrations.delete(owner);
      refresh();
    },
    setVisible(owner: symbol, visible: boolean) {
      const row = registrations.get(owner);
      if (!row || row.visible === visible) return;
      row.visible = visible;
      refresh();
    },
    setVisibleRange(range: typeof visibleRange) {
      if (
        range?.start === visibleRange?.start &&
        range?.end === visibleRange?.end
      )
        return;
      visibleRange = range;
      refresh();
    },
    configure(options: {
      autoEnabled: boolean;
      includeUnhighlightedCollocations?: boolean;
      active: boolean;
      paused?: boolean;
    }) {
      if (autoEnabled && !options.autoEnabled) {
        manual.clear();
        presented.clear();
      }
      autoEnabled = options.autoEnabled;
      includeUnhighlightedCollocations =
        options.includeUnhighlightedCollocations === true;
      active = options.active;
      paused = options.paused === true;
      if (!active) {
        clearTimer();
        flight?.abort();
        flight = null;
        for (const [key, hint] of outcomes) {
          if (hint.status === "loading")
            outcomes.set(key, { ...hint, status: "pending" });
        }
      }
      refresh();
    },
    reveal(term: string, sentence: string) {
      const target = buildWordWiseTarget(term, sentence);
      if (!target) return;
      if (outcomes.get(target.key)?.status !== "ready")
        explicit.add(target.key);
      const selected =
        manual.get(sentence) || new Map<string, PreparedTarget>();
      selected.set(target.term, target);
      manual.delete(sentence);
      manual.set(sentence, selected);
      // Explicit selections are session-local and bounded, too.
      while (manual.size > MAX_CACHE_ENTRIES)
        manual.delete(manual.keys().next().value!);
      const previous = outcomes.get(target.key);
      if (
        previous?.status === "error" ||
        previous?.status === "unavailable" ||
        previous?.status === "denied"
      )
        outcomes.delete(target.key);
      refresh();
    },
    /** Mastery removes explicit reveals in this mounted source as well as
     * rendered highlights. Keep cached meanings for a later intentional reveal. */
    dismiss(term: string) {
      const normalized = normalizeReadingLookupText(term);
      let changed = false;
      for (const [sentence, selected] of manual) {
        if (selected.delete(normalized)) changed = true;
        if (!selected.size) manual.delete(sentence);
      }
      if (changed) refresh();
    },
    retry(key: string) {
      if (outcomes.get(key)?.status !== "error") return;
      outcomes.delete(key);
      explicit.add(key);
      refresh();
    },
    subscribe(sentence: string, listener: () => void) {
      const set = listeners.get(sentence) || new Set<() => void>();
      set.add(listener);
      listeners.set(sentence, set);
      return () => {
        set.delete(listener);
        if (!set.size) listeners.delete(sentence);
      };
    },
    getSnapshot(sentence: string) {
      return snapshots.get(sentence) || EMPTY_HINTS;
    },
  };
}

export type ReadingWordWiseController = ReturnType<
  typeof createReadingWordWise
>;
