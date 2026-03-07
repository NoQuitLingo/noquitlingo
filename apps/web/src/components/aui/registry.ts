import { lazy, type ComponentType, type LazyExoticComponent } from "react";

// Lazy load components to keep bundle size small
const FlashCardStack = lazy(() => import("./FlashCardStack"));
const VocabGrid = lazy(() => import("./VocabGrid"));
const MarkdownMessage = lazy(() => import("./MarkdownMessage"));
const DiffCard = lazy(() => import("./DiffCard"));
const TenseTimeline = lazy(() => import("./TenseTimeline"));
const TaskDashboard = lazy(() => import("./TaskDashboard"));
const InteractiveDemo = lazy(() => import("./interactive/InteractiveDemo"));
const ContextCard = lazy(() => import("./ContextCard"));
const ContextList = lazy(() => import("./ContextList"));
const DictionaryResults = lazy(() => import("./DictionaryResults"));

const COMPONENT_MAP = {
  FlashCardStack,
  VocabGrid,
  MarkdownMessage,
  DiffCard,
  TenseTimeline,
  TaskDashboard,
  InteractiveDemo,
  ContextCard,
  ContextList,
  DictionaryResults,
};

export const getComponent = (
  key: string,
): LazyExoticComponent<ComponentType<unknown>> | null => {
  const map = COMPONENT_MAP as unknown as Record<
    string,
    LazyExoticComponent<ComponentType<unknown>>
  >;
  return map[key] || null;
};
