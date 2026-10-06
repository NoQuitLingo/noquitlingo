import {
  LocalDataError,
  type FeatureDeclaration,
  type LocalPlatform,
} from "./contracts";

const policies = new Set([
  "versioned-content",
  "synced-records",
  "temporary",
  "online-only",
]);
const platforms = new Set(["mobile", "desktop", "browser"]);

/** Registration describes actual owners, never infers offline capability from
 * a URL or from the presence of a database row. Qualification is recorded by tests. */
export function defineFeatureData<const T extends FeatureDeclaration>(
  feature: T,
): T {
  const ids = new Set<string>();
  if (
    !/^[a-z][a-z0-9-]*$/.test(feature.id) ||
    !feature.resources.length ||
    !feature.preparation ||
    !["coordinated", "delegated", "on-demand"].includes(
      feature.preparation.mode,
    ) ||
    !feature.preparation.owner?.trim() ||
    !feature.preparation.detail?.trim()
  )
    throw new LocalDataError("invalid-data");
  for (const resource of feature.resources) {
    if (
      !resource.id ||
      ids.has(resource.id) ||
      !resource.owner?.trim() ||
      !policies.has(resource.policy) ||
      !Number.isSafeInteger(resource.representation) ||
      resource.representation < 1 ||
      !resource.platforms.length ||
      new Set(resource.platforms).size !== resource.platforms.length ||
      resource.platforms.some((platform) => !platforms.has(platform))
    )
      throw new LocalDataError("invalid-data");
    if (resource.policy === "online-only" && !resource.reason?.trim())
      throw new LocalDataError("invalid-data");
    ids.add(resource.id);
  }
  const commands = new Set<string>();
  for (const command of feature.commands) {
    if (
      !command.id ||
      !command.owner?.trim() ||
      commands.has(command.id) ||
      !["local", "delegated", "online"].includes(command.mode) ||
      (command.mode === "online" && !command.reason?.trim())
    )
      throw new LocalDataError("invalid-data");
    commands.add(command.id);
  }
  return Object.freeze(feature);
}
export function createFeatureRegistry(features: readonly FeatureDeclaration[]) {
  const registry = new Map<string, FeatureDeclaration>();
  const replayOwners = new Map<string, FeatureDeclaration>();
  for (const declaration of features) {
    if (registry.has(declaration.id)) throw new LocalDataError("invalid-data");
    const feature = defineFeatureData(declaration);
    registry.set(feature.id, feature);
    for (const command of feature.commands) {
      if (command.mode !== "local") continue;
      if (replayOwners.has(command.id))
        throw new LocalDataError("invalid-data");
      replayOwners.set(command.id, feature);
    }
  }
  const supports = (feature: FeatureDeclaration, platform?: LocalPlatform) =>
    !platform ||
    feature.resources.some((resource) => resource.platforms.includes(platform));
  return {
    get(id: string, platform?: LocalPlatform) {
      const feature = registry.get(id);
      if (!feature || !supports(feature, platform))
        throw new LocalDataError("invalid-data");
      return feature;
    },
    commandOwner(id: string, platform: LocalPlatform) {
      const feature = replayOwners.get(id);
      if (!feature || !supports(feature, platform))
        throw new LocalDataError("invalid-data");
      return feature;
    },
    declarations(platform?: LocalPlatform) {
      return [...registry.values()].filter((feature) =>
        supports(feature, platform),
      );
    },
    coverage(platform?: LocalPlatform) {
      return [...registry.values()].flatMap((feature) =>
        feature.resources
          .filter(
            (resource) => !platform || resource.platforms.includes(platform),
          )
          .map((resource) => ({
            feature: feature.id,
            resource: resource.id,
            policy: resource.policy,
            owner: resource.owner,
            representation: resource.representation,
            platforms: resource.platforms,
            reason: resource.reason,
            preparation: feature.preparation,
            commands: feature.commands,
            status: "registered" as const,
          })),
      );
    },
  };
}
