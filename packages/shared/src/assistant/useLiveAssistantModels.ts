import {
  authService,
  isLiveAssistantModel,
  liveAssistantProviderForModel,
  type ClientCapabilities,
  type LiveAssistantModelId,
} from "@noquitlingo/api";
import {
  getClientCapabilitiesSnapshot,
  refreshClientCapabilities,
  useClientCapabilities,
} from "../client-policy/runtime";

type Feature = NonNullable<ClientCapabilities["features"]["live_assistant"]>;
export type AssistantSurface = Feature["surface"];
export type AssistantModel = Feature["models"][number];

export function liveAssistantFeature(
  caps: ClientCapabilities | null | undefined,
) {
  const feature = caps?.features?.live_assistant;
  if (
    feature?.state !== "available" ||
    (feature.surface !== "api" && feature.surface !== "fixture") ||
    !Array.isArray(feature.models)
  )
    return null;
  // A partial offer could silently turn an invalid list into a sole recipient.
  const ids = new Set<LiveAssistantModelId>();
  for (const model of feature.models) {
    if (
      !isLiveAssistantModel(model?.id) ||
      ids.has(model.id) ||
      model.provider !== liveAssistantProviderForModel(model.id) ||
      (model.supports_text !== undefined &&
        typeof model.supports_text !== "boolean") ||
      typeof model.name !== "string" ||
      !model.name.trim()
    )
      return null;
    ids.add(model.id);
  }
  return feature;
}

/** Infer a sole model only for a known empty choice, never before account hydration. */
export function useLiveAssistantModels(
  savedModel: LiveAssistantModelId | null | undefined,
) {
  const caps = useClientCapabilities();
  const feature = liveAssistantFeature(caps);
  const models = feature?.models ?? [];
  const invalid =
    caps?.features?.live_assistant?.state === "available" && !feature;
  const selectedModel =
    savedModel === null && models.length === 1
      ? models[0]
      : (models.find((model) => model.id === savedModel) ?? null);
  const current = authService.captureRuntimeGuard();

  return {
    status:
      caps === undefined
        ? "loading"
        : caps === null || invalid
          ? "error"
          : "ready",
    feature,
    models,
    selectedModel,
    pickerAvailable: caps?.features?.beta_opt_in?.state === "available",
    isSelectable: (value: unknown): value is LiveAssistantModelId =>
      current() &&
      getClientCapabilitiesSnapshot() === caps &&
      models.some((model) => model.id === value),
    retry: () => {
      if (current()) void refreshClientCapabilities();
    },
  } as const;
}
