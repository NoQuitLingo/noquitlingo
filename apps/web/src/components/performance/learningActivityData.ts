export interface LearningActivityStudyEntry {
  date: string;
  label?: string;
  total: number;
  reading: number;
  sentence_study: number;
  voice: number;
  review?: number;
  podcast?: number;
}

export const selectLearningActivityDailyData = ({
  contributionDaily,
}: {
  contributionDaily: LearningActivityStudyEntry[];
  trendDaily: LearningActivityStudyEntry[];
}): LearningActivityStudyEntry[] => contributionDaily;
