import { createFeatureRegistry } from "./registry";
import { activityData } from "./features/activity";
import { audioData } from "./features/audio";
import {
  accountData,
  importsData,
  preferencesData,
} from "./features/existingOwners";
import { annotationsData } from "./features/annotations";
import { learningData } from "./features/learning";
import { libraryData } from "./features/library";
import { navigationData } from "./features/navigation";
import { notesData } from "./features/notes";
import { podcastData } from "./features/podcast";
import { podcastClipData } from "./features/podcastClips";
import { podcastListsData } from "./features/podcastLists";
import { readingData } from "./features/reading";
import { savedResultsData } from "./features/savedResults";
import { statisticsData } from "./features/statistics";
import { visualData } from "./features/visual";
import { vocabularyData } from "./features/vocabulary";
import { voiceData } from "./features/voice";

/** App composition imports this inventory; feature modules only import the
 * declaration helper, avoiding a registry -> runtime -> registry value cycle.
 * Coverage is source registration, not proof of native or browser qualification. */
export const productFeatureRegistry = createFeatureRegistry([
  navigationData,
  libraryData,
  readingData,
  podcastData,
  podcastListsData,
  audioData,
  visualData,
  savedResultsData,
  vocabularyData,
  notesData,
  annotationsData,
  learningData,
  podcastClipData,
  activityData,
  statisticsData,
  voiceData,
  preferencesData,
  importsData,
  accountData,
]);
