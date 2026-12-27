import type {
  CollocationBootstrapSnapshot,
  InitialCollocationEntry,
} from "@noquitlingo/shared";
import type { ContentBlock } from "../content/types";

/** Match the server's nonblank paragraph ordinals against the admitted core.
 * Keep the original strings as keys for the viewport's demand loader. */
export function readingCollocationSeeds(
  blocks: readonly ContentBlock[],
  snapshot: CollocationBootstrapSnapshot | undefined,
): InitialCollocationEntry[] {
  if (!snapshot?.entries?.length) return [];
  const hits = new Map(
    snapshot.entries.map((entry) => [entry.sentence_index, entry.collocations]),
  );
  const seeds: InitialCollocationEntry[] = [];
  let index = 0;
  for (const block of blocks) {
    if (block.type !== "paragraph" || !block.sentences) continue;
    for (const sentence of block.sentences) {
      if (!/\S/.test(sentence)) continue;
      const collocations = hits.get(index++);
      if (collocations) {
        seeds.push({
          sentence,
          collocations: collocations.map(
            ({ reasoning, key_word, confidence, ...span }) => ({
              ...span,
              reasoning: reasoning ?? undefined,
              key_word: key_word ?? undefined,
              confidence: confidence ?? undefined,
            }),
          ),
        });
        if (seeds.length === hits.size) return seeds;
      }
      if (index > snapshot.end_index) return seeds;
    }
  }
  return seeds;
}
