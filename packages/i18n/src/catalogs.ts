import activityEnUs from "./locales/en-US/activity.json";
import authEnUs from "./locales/en-US/auth.json";
import auiEnUs from "./locales/en-US/aui.json";
import commonEnUs from "./locales/en-US/common.json";
import contentEnUs from "./locales/en-US/content.json";
import desktopEnUs from "./locales/en-US/desktop.json";
import diagnosticsEnUs from "./locales/en-US/diagnostics.json";
import dictionaryEnUs from "./locales/en-US/dictionary.json";
import errorsEnUs from "./locales/en-US/errors.json";
import learningEnUs from "./locales/en-US/learning.json";
import navigationEnUs from "./locales/en-US/navigation.json";
import playerEnUs from "./locales/en-US/player.json";
import podcastEnUs from "./locales/en-US/podcast.json";
import readingEnUs from "./locales/en-US/reading.json";
import settingsEnUs from "./locales/en-US/settings.json";
import sourcesEnUs from "./locales/en-US/sources.json";
import voiceEnUs from "./locales/en-US/voice.json";
import activityZhCn from "./locales/zh-CN/activity.json";
import authZhCn from "./locales/zh-CN/auth.json";
import auiZhCn from "./locales/zh-CN/aui.json";
import commonZhCn from "./locales/zh-CN/common.json";
import contentZhCn from "./locales/zh-CN/content.json";
import desktopZhCn from "./locales/zh-CN/desktop.json";
import diagnosticsZhCn from "./locales/zh-CN/diagnostics.json";
import dictionaryZhCn from "./locales/zh-CN/dictionary.json";
import errorsZhCn from "./locales/zh-CN/errors.json";
import learningZhCn from "./locales/zh-CN/learning.json";
import navigationZhCn from "./locales/zh-CN/navigation.json";
import playerZhCn from "./locales/zh-CN/player.json";
import podcastZhCn from "./locales/zh-CN/podcast.json";
import readingZhCn from "./locales/zh-CN/reading.json";
import settingsZhCn from "./locales/zh-CN/settings.json";
import sourcesZhCn from "./locales/zh-CN/sources.json";
import voiceZhCn from "./locales/zh-CN/voice.json";

export const DEFAULT_NAMESPACE = "common";

export const enUsResources = {
  activity: activityEnUs,
  auth: authEnUs,
  aui: auiEnUs,
  common: commonEnUs,
  content: contentEnUs,
  desktop: desktopEnUs,
  diagnostics: diagnosticsEnUs,
  dictionary: dictionaryEnUs,
  errors: errorsEnUs,
  learning: learningEnUs,
  navigation: navigationEnUs,
  player: playerEnUs,
  podcast: podcastEnUs,
  reading: readingEnUs,
  settings: settingsEnUs,
  sources: sourcesEnUs,
  voice: voiceEnUs,
} as const;

export const zhCnResources = {
  activity: activityZhCn,
  auth: authZhCn,
  aui: auiZhCn,
  common: commonZhCn,
  content: contentZhCn,
  desktop: desktopZhCn,
  diagnostics: diagnosticsZhCn,
  dictionary: dictionaryZhCn,
  errors: errorsZhCn,
  learning: learningZhCn,
  navigation: navigationZhCn,
  player: playerZhCn,
  podcast: podcastZhCn,
  reading: readingZhCn,
  settings: settingsZhCn,
  sources: sourcesZhCn,
  voice: voiceZhCn,
} as const;

export const bundledResources = {
  "en-US": enUsResources,
  "zh-CN": zhCnResources,
} as const;

export type MessageNamespace = keyof typeof enUsResources;
export const MESSAGE_NAMESPACES = Object.keys(
  enUsResources,
) as MessageNamespace[];
