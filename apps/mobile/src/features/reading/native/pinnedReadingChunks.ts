import type { NativeReadingNode } from "./types";

export interface PinnedReadingChunk {
  chunkIndex: number;
  nodeStartIndex: number;
  nodeEndIndex: number;
  nodes: NativeReadingNode[];
  paragraphCount: number;
  sentenceCount: number;
  sentenceStartIndex: number | null;
  sentenceEndIndex: number | null;
}

export interface PinnedReadingChunkPlan {
  chunks: PinnedReadingChunk[];
  totalNodeCount: number;
  totalSentenceCount: number;
}

export interface BuildPinnedChunkPlanOptions {
  maxParagraphsPerChunk?: number;
}

export interface SelectInitialPinnedChunksOptions {
  targetSentenceIndex?: number | null;
  initialChunkCount?: number;
  afterTargetChunkCount?: number;
}

const defaultMaxParagraphsPerChunk = 4;
const defaultInitialChunkCount = 2;
const defaultAfterTargetChunkCount = 1;

const normalizePositiveInteger = (value: number | undefined, fallback: number) =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.max(1, Math.floor(value))
    : fallback;

const normalizeNonNegativeInteger = (
  value: number | undefined,
  fallback: number,
) =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : fallback;

const getNodeSentenceCount = (node: NativeReadingNode): number =>
  node.kind === "paragraph" ? node.sentences.length : 0;

const getNodeSentenceStart = (node: NativeReadingNode): number | null =>
  node.kind === "paragraph" ? node.sentenceStartIndex : null;

const getNodeSentenceEnd = (node: NativeReadingNode): number | null =>
  node.kind === "paragraph" ? node.sentenceEndIndex : null;

const buildChunk = ({
  chunkIndex,
  nodeStartIndex,
  nodes,
}: {
  chunkIndex: number;
  nodeStartIndex: number;
  nodes: NativeReadingNode[];
}): PinnedReadingChunk => {
  const sentenceStarts = nodes
    .map(getNodeSentenceStart)
    .filter((value): value is number => value !== null);
  const sentenceEnds = nodes
    .map(getNodeSentenceEnd)
    .filter((value): value is number => value !== null);

  return {
    chunkIndex,
    nodeStartIndex,
    nodeEndIndex: nodeStartIndex + nodes.length - 1,
    nodes,
    paragraphCount: nodes.filter((node) => node.kind === "paragraph").length,
    sentenceCount: nodes.reduce(
      (total, node) => total + getNodeSentenceCount(node),
      0,
    ),
    sentenceStartIndex: sentenceStarts.length ? Math.min(...sentenceStarts) : null,
    sentenceEndIndex: sentenceEnds.length ? Math.max(...sentenceEnds) : null,
  };
};

export function buildPinnedChunkPlan(
  nodes: NativeReadingNode[],
  options: BuildPinnedChunkPlanOptions = {},
): PinnedReadingChunkPlan {
  const maxParagraphsPerChunk = normalizePositiveInteger(
    options.maxParagraphsPerChunk,
    defaultMaxParagraphsPerChunk,
  );
  const chunks: PinnedReadingChunk[] = [];
  let currentNodes: NativeReadingNode[] = [];
  let currentNodeStartIndex = 0;
  let currentParagraphCount = 0;

  const flush = () => {
    if (!currentNodes.length) {
      return;
    }

    chunks.push(
      buildChunk({
        chunkIndex: chunks.length,
        nodeStartIndex: currentNodeStartIndex,
        nodes: currentNodes,
      }),
    );
    currentNodes = [];
    currentParagraphCount = 0;
  };

  nodes.forEach((node, nodeIndex) => {
    if (
      node.kind === "paragraph" &&
      currentParagraphCount >= maxParagraphsPerChunk &&
      currentNodes.length > 0
    ) {
      flush();
      currentNodeStartIndex = nodeIndex;
    } else if (!currentNodes.length) {
      currentNodeStartIndex = nodeIndex;
    }

    currentNodes.push(node);
    if (node.kind === "paragraph") {
      currentParagraphCount += 1;
    }
  });
  flush();

  return {
    chunks,
    totalNodeCount: nodes.length,
    totalSentenceCount: nodes.reduce(
      (total, node) => total + getNodeSentenceCount(node),
      0,
    ),
  };
}

export function findPinnedChunkForSentence(
  plan: PinnedReadingChunkPlan,
  sentenceIndex: number,
): number | null {
  if (!Number.isFinite(sentenceIndex)) {
    return null;
  }

  const chunk = plan.chunks.find(
    (candidate) =>
      candidate.sentenceStartIndex !== null &&
      candidate.sentenceEndIndex !== null &&
      sentenceIndex >= candidate.sentenceStartIndex &&
      sentenceIndex <= candidate.sentenceEndIndex,
  );

  return chunk?.chunkIndex ?? null;
}

export function selectInitialPinnedChunks(
  plan: PinnedReadingChunkPlan,
  options: SelectInitialPinnedChunksOptions = {},
): number[] {
  if (plan.chunks.length === 0) {
    return [];
  }

  const targetSentenceIndex = options.targetSentenceIndex;
  if (
    typeof targetSentenceIndex === "number" &&
    Number.isFinite(targetSentenceIndex)
  ) {
    const targetChunkIndex = findPinnedChunkForSentence(plan, targetSentenceIndex);
    if (targetChunkIndex !== null) {
      const afterTargetChunkCount = normalizeNonNegativeInteger(
        options.afterTargetChunkCount,
        defaultAfterTargetChunkCount,
      );
      const finalChunkIndex = Math.min(
        plan.chunks.length - 1,
        targetChunkIndex + afterTargetChunkCount,
      );
      return Array.from(
        { length: finalChunkIndex - targetChunkIndex + 1 },
        (_, offset) => targetChunkIndex + offset,
      );
    }
  }

  const initialChunkCount = normalizePositiveInteger(
    options.initialChunkCount,
    defaultInitialChunkCount,
  );
  return plan.chunks
    .slice(0, initialChunkCount)
    .map((chunk) => chunk.chunkIndex);
}

export function collectPinnedChunkSentences(
  chunk: PinnedReadingChunk,
): string[] {
  return chunk.nodes.flatMap((node) =>
    node.kind === "paragraph" ? node.sentences : [],
  );
}
