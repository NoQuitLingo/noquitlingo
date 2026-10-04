import { LocalDataError, type FeatureDeclaration } from "./contracts";

/** Registration describes actual owners, never infers offline capability from
 * a URL or from the presence of a database row. Qualification is recorded by tests. */
export function defineFeatureData<const T extends FeatureDeclaration>(feature: T): T {
  const ids = new Set<string>();
  if (!/^[a-z][a-z0-9-]*$/.test(feature.id)) throw new LocalDataError("invalid-data");
  for (const resource of feature.resources) {
    if (!resource.id || ids.has(resource.id) || !resource.owner || !Number.isSafeInteger(resource.representation) || resource.representation < 1 || !resource.platforms.length) throw new LocalDataError("invalid-data");
    if (resource.policy === "online-only" && !resource.reason?.trim()) throw new LocalDataError("invalid-data");
    ids.add(resource.id);
  }
  const commands = new Set<string>();
  for (const command of feature.commands) {
    if (!command.id || !command.owner || commands.has(command.id) || (command.mode === "online" && !command.reason?.trim())) throw new LocalDataError("invalid-data");
    commands.add(command.id);
  }
  return Object.freeze(feature);
}
export function createFeatureRegistry(features: readonly FeatureDeclaration[]) {
  const registry = new Map<string, FeatureDeclaration>();
  for (const declaration of features) {
    if (registry.has(declaration.id)) throw new LocalDataError("invalid-data");
    registry.set(declaration.id, defineFeatureData(declaration));
  }
  return {
    get(id: string) { const feature = registry.get(id); if (!feature) throw new LocalDataError("invalid-data"); return feature; },
    coverage() {
      return [...registry.values()].flatMap((feature) => feature.resources.map((resource) => ({
        feature: feature.id, resource: resource.id, policy: resource.policy,
        owner: resource.owner, platforms: resource.platforms, reason: resource.reason,
      })));
    },
  };
}
