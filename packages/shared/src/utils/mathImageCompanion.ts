export interface MathImageCompanion {
  imagePath: string;
  width: number;
  height: number;
  alt?: string;
}

type FormulaBlock = {
  type?: string;
  semantic_role?: string | null;
  image_path?: string | null;
  image_width?: number | null;
  image_height?: number | null;
  alt?: string | null;
};

/** Presentation metadata on an existing formula owner, never another sentence
 * or page. Transport still independently admits the source/revision/resource. */
export function getMathImageCompanion(
  block: FormulaBlock,
): MathImageCompanion | null {
  const width = block.image_width;
  const height = block.image_height;
  if (
    block.type !== "paragraph" ||
    block.semantic_role !== "math" ||
    !block.image_path ||
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width > 65535 ||
    height > 65535 ||
    width * height > 16 * 1024 * 1024
  ) {
    return null;
  }
  return {
    imagePath: block.image_path,
    width,
    height,
    alt: block.alt ?? undefined,
  };
}
