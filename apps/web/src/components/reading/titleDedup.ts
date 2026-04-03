export const shouldSuppressDuplicateHeading = (
  blockText: string,
  articleTitle: string,
  blockIndex: number,
): boolean => {
  if (blockIndex !== 0) {
    return false;
  }

  const normalize = (value: string) =>
    value.trim().toLowerCase().replace(/\s+/g, " ");

  const normalizedHeading = normalize(blockText);
  const normalizedTitle = normalize(articleTitle);

  if (!normalizedHeading || !normalizedTitle) {
    return false;
  }

  return normalizedHeading === normalizedTitle;
};

export const removeLeadingDuplicateTitleHeading = <
  T extends { type: string; text?: string },
>(
  blocks: T[],
  articleTitle: string,
): T[] => {
  let headingCount = 0;
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (block.type !== "heading") {
      continue;
    }

    if (
      shouldSuppressDuplicateHeading(
        block.text || "",
        articleTitle,
        headingCount,
      )
    ) {
      return [...blocks.slice(0, index), ...blocks.slice(index + 1)];
    }

    break;
  }

  return blocks;
};
