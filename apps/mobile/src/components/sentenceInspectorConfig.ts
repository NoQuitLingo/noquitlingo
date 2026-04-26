export const SENTENCE_INSPECTOR_STAGES = [1, 2, 3] as const;

export const SENTENCE_INSPECTOR_STAGE_LABELS: Record<number, string> = {
  1: "Simple Explanation",
  2: "Detailed Breakdown",
  3: "中文深度解释",
};

export const getSentenceInspectorType = (unclearType?: string | null) => {
  const normalized = (unclearType || "").trim();
  return normalized || "both";
};
