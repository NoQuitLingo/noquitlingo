export interface LearningActivityStudyEntry {
  date: string;
  label?: string;
  total: number;
  reading: number;
  visual_reading?: number;
  youtube?: number;
  sentence_study: number;
  voice: number;
  sentence_review?: number;
  article_review?: number;
  review?: number;
  podcast?: number;
  podcast_normal?: number;
  podcast_intensive?: number;
}

export const buildLearningTrendsCsv = (
  data: LearningActivityStudyEntry[],
): string => {
  const headers = [
    "Period",
    "Total (min)",
    "Reading (min)",
    "Visual Reading (min)",
    "YouTube (min)",
    "Sentence (min)",
    "Voice (min)",
    "Review (min)",
    "Podcast Normal (min)",
    "Podcast Intensive (min)",
  ];
  const rows = data.map((entry) => [
    entry.label || entry.date,
    Math.round(entry.total / 60),
    Math.round(entry.reading / 60),
    Math.round((entry.visual_reading ?? 0) / 60),
    Math.round((entry.youtube ?? 0) / 60),
    Math.round(entry.sentence_study / 60),
    Math.round(entry.voice / 60),
    Math.round((entry.review ?? 0) / 60),
    Math.round((entry.podcast_normal ?? entry.podcast ?? 0) / 60),
    Math.round((entry.podcast_intensive ?? 0) / 60),
  ]);

  return [headers.join(","), ...rows.map((row) => row.join(","))].join("\n");
};

export const selectLearningActivityDailyData = ({
  contributionDaily,
}: {
  contributionDaily: LearningActivityStudyEntry[];
  trendDaily: LearningActivityStudyEntry[];
}): LearningActivityStudyEntry[] => contributionDaily;
