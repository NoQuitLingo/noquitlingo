import { runWithRequestDeadline } from "@noquitlingo/api";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import { CacheReadError } from "../clientCache/errors";
import type { createFeatureRegistry } from "./registry";
import { localBatchChanges } from "./changes";
import {
  LOCAL_DATA_LIMITS,
  LocalDataError,
  normalizeLocalSearch,
  type LocalBatch,
  type LocalChange,
  type LocalCheckpointIdPageQuery,
  type LocalCommand,
  type LocalDataStorage,
  type LocalLibraryPageQuery,
  type LocalReadContext,
  type LocalResource,
  type PreparationRecipe,
  type LocalPlatform,
} from "./contracts";

type Admission = {
  scope: string;
  epoch: number;
  generation: number;
  controller: AbortController;
};
type SyncState = {
  feature: string;
  status: "idle" | "running" | "deferred" | "failed";
  due: number;
  failures: number;
};
/** Scoped owner for records and preparation. Existing content/download/write
 * owners remain separate and can register bounded recipes or delegated commands. */
export class LocalDataRuntime {
  private admission: Admission | null = null;
  private epoch = 0;
  private opening?: Promise<LocalDataStorage>;
  private activation: Promise<void> = Promise.resolve();
  private listeners = new Set<(change?: LocalChange) => void>();
  private flights = new Map<
    string,
    { work: Promise<void>; revision: number }
  >();
  private refreshRevision = 0;
  private featureRefreshRevisions = new Map<string, number>();
  private targetRefreshRevisions = new Map<string, number>();
  private refreshes = new Map<string, SyncState>();
  private recipes = new Map<string, PreparationRecipe>();
  private commands = new Map<string, LocalCommand>();
  private preparation = new Set<string>();
  private networkPreparationHolds = new Set<symbol>();
  private recipeDue = new Map<string, number>();
  private enabled = true;
  private localPreparationEnabled = true;
  private timer?: ReturnType<typeof setTimeout>;
  private unsubscribe?: () => void;
  private cacheSubscription?: () => void;
  private replay?: Promise<void>;
  private replayRequested = false;
  private replayTimer?: ReturnType<typeof setTimeout>;
  private replayRetries = new Map<string, { due: number; failures: number }>();
  private featureRegistry?: {
    registry: ReturnType<typeof createFeatureRegistry>;
    platform: LocalPlatform;
  };

  /** Installed before app owners register. Isolated storage contract fixtures
   * can still construct a runtime without loading the product composition. */
  useFeatureRegistry(
    registry: ReturnType<typeof createFeatureRegistry>,
    platform: LocalPlatform,
  ) {
    if (this.featureRegistry || this.commands.size || this.recipes.size)
      throw new LocalDataError("invalid-data");
    this.featureRegistry = { registry, platform };
  }
  assertFeatureComposition() {
    if (!this.featureRegistry) throw new LocalDataError("invalid-data");
    const { registry, platform } = this.featureRegistry;
    for (const feature of registry.declarations(platform)) {
      for (const command of feature.commands) {
        if (command.mode === "local" && !this.commands.has(command.id))
          throw new LocalDataError("invalid-data");
      }
      if (
        feature.preparation.mode === "coordinated" &&
        ![...this.recipes.values()].some(
          (recipe) => recipe.feature === feature.id,
        )
      ) {
        throw new LocalDataError("invalid-data");
      }
    }
  }
  featureCoverage() {
    if (!this.featureRegistry) return [];
    const { registry, platform } = this.featureRegistry;
    return registry.coverage(platform).map((row) => ({
      ...row,
      registeredCommands: row.commands
        .filter((command) => this.commands.has(command.id))
        .map((command) => command.id),
      registeredRecipes: [...this.recipes.values()]
        .filter((recipe) => recipe.feature === row.feature)
        .map((recipe) => recipe.id),
    }));
  }

  constructor(
    private readonly open: () => Promise<LocalDataStorage>,
    private readonly now = Date.now,
  ) {}
  private async storage() {
    if (!this.opening)
      this.opening = this.open()
        .then((storage) => {
          this.unsubscribe = storage.subscribe?.((change) => {
            const current = this.admission;
            if (current?.scope !== change.scope) return;
            if (change.kind === "restriction") {
              this.retire();
              this.emit(change);
              return;
            }
            if (change.generation > current.generation) {
              current.controller.abort();
              this.admission = {
                ...current,
                epoch: ++this.epoch,
                generation: change.generation,
                controller: new AbortController(),
              };
              this.flights.clear();
              this.refreshes.clear();
              this.resetReplaySchedule();
            }
            this.emit(change);
          });
          return storage;
        })
        .catch((error) => {
          this.opening = undefined;
          throw error;
        });
    return this.opening;
  }
  private emit(change?: LocalChange) {
    for (const listener of this.listeners) {
      try {
        listener(change);
      } catch {
        /* Isolate observers. */
      }
    }
  }
  subscribe(listener: (change?: LocalChange) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  getAdmission() {
    return this.admission
      ? { scope: this.admission.scope, epoch: this.admission.epoch }
      : null;
  }
  private resetReplaySchedule() {
    this.replayRetries.clear();
    this.replayRequested = false;
    if (this.replayTimer) clearTimeout(this.replayTimer);
    this.replayTimer = undefined;
  }
  private retire() {
    this.admission?.controller.abort();
    this.admission = null;
    this.epoch++;
    this.flights.clear();
    this.refreshes.clear();
    this.networkPreparationHolds.clear();
    this.recipeDue.clear();
    this.featureRefreshRevisions.clear();
    this.targetRefreshRevisions.clear();
    this.resetReplaySchedule();
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
  async erase(scope: string) {
    if (this.admission?.scope === scope) {
      this.retire();
      this.emit();
    }
    await this.activation.catch(() => undefined);
    const storage = await this.storage();
    if (!storage.purge) throw new LocalDataError("storage-unavailable");
    await storage.purge(scope);
  }
  setScope(scope: string | null) {
    this.retire();
    const epoch = this.epoch;
    this.emit();
    const previous = this.activation.catch(() => undefined);
    this.activation = previous.then(async () => {
      if (!scope || epoch !== this.epoch) return;
      const storage = await this.storage();
      if (epoch !== this.epoch) return;
      const generation = await storage.admit(scope);
      if (epoch !== this.epoch) return;
      this.admission = {
        scope,
        epoch,
        generation,
        controller: new AbortController(),
      };
      this.emit();
      this.wake();
    });
    void this.activation.catch(() => this.emit());
  }
  attach(cache: ClientReadCache) {
    this.cacheSubscription?.();
    this.setScope(cache.getScope());
    this.cacheSubscription = cache.subscribe((change) => {
      if (change.kind === "scope") this.setScope(change.scope);
      // Cache clearing is disposable maintenance, not business-data deletion.
      else if (change.kind === "denied" && change.scope && !change.domains) {
        void this.restrict(change.scope).catch(() => undefined);
      }
    });
  }
  async context(): Promise<LocalReadContext> {
    await this.activation;
    const admission = this.admission;
    if (!admission) throw new LocalDataError("restricted");
    return this.scopedContext(admission, await this.storage());
  }
  private scopedContext(
    admission: Admission,
    storage: LocalDataStorage,
    signal = admission.controller.signal,
  ): LocalReadContext {
    const check = () => {
      if (
        admission !== this.admission ||
        admission.controller.signal.aborted ||
        signal.aborted
      )
        throw new LocalDataError("retired");
    };
    return {
      scope: admission.scope,
      signal,
      query: async (query) => {
        check();
        // Display searches use the same NFKC/case-folded identity as projected
        // record indexes; SQLite instr and IndexedDB includes are case-sensitive.
        const result = await storage.query(admission.scope, {
          ...query,
          ...(query.search !== undefined
            ? { search: normalizeLocalSearch(query.search) }
            : {}),
        });
        check();
        return result;
      },
      checkpoint: async (id) => {
        check();
        const result = await storage.checkpoint(admission.scope, id);
        check();
        return result;
      },
      ...(storage.checkpointIdPage
        ? {
            checkpointIdPage: async (query: LocalCheckpointIdPageQuery) => {
              check();
              const result = await storage.checkpointIdPage!(
                admission.scope,
                query,
                signal,
              );
              check();
              return result;
            },
          }
        : {}),
      ...(storage.libraryPageSnapshot
        ? {
            libraryPageSnapshot: async (query: LocalLibraryPageQuery) => {
              check();
              const result = await storage.libraryPageSnapshot!(
                admission.scope,
                {
                  ...query,
                  ...(query.search !== undefined
                    ? { search: normalizeLocalSearch(query.search) }
                    : {}),
                },
                signal,
              );
              check();
              return result;
            },
          }
        : {}),
      commit: async (batch) => {
        check();
        const result = await storage.apply(
          admission.scope,
          admission.generation,
          batch,
        );
        check();
        if (result.status === "obsolete") throw new LocalDataError("retired");
        // A concurrent flush has already taken (or is taking) its snapshot.
        // Coalesce writes that could otherwise miss that batch.
        if (batch.operation && this.replay) this.replayRequested = true;
        // SQL/IndexedDB already publish this exact receipt. IPC can subscribe
        // only to peers, and still requires the caller's local notification.
        if (!storage.publishesOwnCommits || !storage.subscribe)
          this.emit({
            scope: admission.scope,
            generation: admission.generation,
            kind: "commit",
            collections: result.collections,
            ...localBatchChanges(batch),
          });
        return result;
      },
    };
  }
  refreshState(id: string) {
    return this.refreshes.get(id)?.status ?? "idle";
  }
  changed(collections: LocalChange["collections"]) {
    const current = this.admission;
    if (current)
      this.emit({
        scope: current.scope,
        generation: current.generation,
        kind: "commit",
        collections,
      });
  }
  requestRefresh(features?: readonly string[]) {
    if (features === undefined) {
      this.refreshRevision++;
      this.refreshes.clear();
      this.recipeDue.clear();
    } else {
      const affected = new Set(features);
      if (!affected.size) return;
      for (const feature of affected)
        this.featureRefreshRevisions.set(
          feature,
          (this.featureRefreshRevisions.get(feature) ?? 0) + 1,
        );
      for (const [id, state] of this.refreshes)
        if (affected.has(state.feature)) this.refreshes.delete(id);
      for (const recipe of this.recipes.values())
        if (affected.has(recipe.feature)) this.recipeDue.delete(recipe.id);
    }
    this.wakeSoon();
  }
  /** Let the next ordinary read revalidate an idle snapshot, without scheduling work. */
  expireResourceOnNextRead(resource: Pick<LocalResource<unknown>, "id">) {
    if (this.refreshes.get(resource.id)?.status === "idle")
      this.refreshes.delete(resource.id);
  }
  /** Capture a first read without starting or following a replacement refresh. */
  pendingSynchronization(
    resource: Pick<LocalResource<unknown>, "id" | "feature">,
  ) {
    const flight = this.flights.get(resource.id);
    if (!flight) return undefined;
    const admission = this.admission;
    return {
      work: flight.work,
      isCurrent: () =>
        admission === this.admission &&
        flight.revision ===
          this.refreshRevisionFor(resource.feature, resource.id),
    };
  }
  /** Refresh an exact retained reader without waking its feature's other readers. */
  requestResourceRefresh(resource: Pick<LocalResource<unknown>, "id">) {
    const previousRead = this.flights.get(resource.id)?.work;
    this.refreshes.delete(resource.id);
    this.requestRecipeRefresh(resource.id);
    return previousRead;
  }
  /** Persisted input hints belong to the recipe; this fences an in-flight turn. */
  requestRecipeRefresh(id: string) {
    this.targetRefreshRevisions.set(
      id,
      (this.targetRefreshRevisions.get(id) ?? 0) + 1,
    );
    this.recipeDue.delete(id);
    this.wakeSoon();
  }
  private refreshRevisionFor(feature: string, id: string) {
    return (
      this.refreshRevision +
      (this.featureRefreshRevisions.get(feature) ?? 0) +
      (this.targetRefreshRevisions.get(id) ?? 0)
    );
  }
  synchronize<T>(resource: LocalResource<T>, force = false): Promise<void> {
    this.featureRegistry?.registry.get(
      resource.feature,
      this.featureRegistry.platform,
    );
    const existing = this.flights.get(resource.id);
    if (existing)
      return resource.isSynchronizationComplete ||
        existing.revision !==
          this.refreshRevisionFor(resource.feature, resource.id)
        ? this.completeSharedSynchronization(
            resource,
            existing.work,
            force,
            this.admission,
            existing.revision,
          )
        : existing.work;
    const previous = this.refreshes.get(resource.id);
    if (!this.enabled) {
      this.refreshes.set(resource.id, {
        feature: resource.feature,
        status: "deferred",
        due: 0,
        failures: previous?.failures ?? 0,
      });
      this.emit();
      return Promise.resolve();
    }
    if (!force && previous && previous.due > this.now())
      return previous.status === "idle" && resource.isSynchronizationComplete
        ? this.completeSharedSynchronization(
            resource,
            Promise.resolve(),
            force,
            this.admission,
            this.refreshRevisionFor(resource.feature, resource.id),
          )
        : Promise.resolve();
    return this.startSynchronization(resource, force);
  }
  private async completeSharedSynchronization<T>(
    resource: LocalResource<T>,
    shared: Promise<void>,
    force: boolean,
    admission: Admission | null,
    revision: number,
  ): Promise<void> {
    // A page receipt is not a completed report. Never continue a rejected flight
    // or hand an old caller's resource to a newly activated account, including ABA.
    await shared;
    for (;;) {
      if (!admission || admission !== this.admission)
        throw new LocalDataError("retired");
      // An accepted mutation can invalidate work after it publishes local data,
      // but before the shared promise settles. Coalesce one fresh acquisition.
      if (revision !== this.refreshRevisionFor(resource.feature, resource.id))
        return this.synchronize(resource, force);
      if (!resource.isSynchronizationComplete) return;
      const flight = this.flights.get(resource.id);
      if (flight) {
        await flight.work;
        continue;
      }
      const before = this.refreshes.get(resource.id);
      const complete = await resource.isSynchronizationComplete({
        ...(await this.context()),
        refreshRequested: force,
      });
      if (admission !== this.admission) throw new LocalDataError("retired");
      if (revision !== this.refreshRevisionFor(resource.feature, resource.id))
        return this.synchronize(resource, force);
      if (complete) return;
      // Validation yields to other owners. Recheck before reserving a continuation
      // so all foreground windows still share one acquisition, without extra POSTs.
      if (this.flights.has(resource.id)) continue;
      const current = this.refreshes.get(resource.id);
      if (current?.status === "failed") throw new CacheReadError("unavailable");
      if (current !== before) continue;
      if (!this.enabled || (!force && current?.status === "deferred"))
        return this.synchronize(resource, force);
      // Preserve the caller's explicit-retry authority, not a fabricated force.
      return this.startSynchronization(resource, force);
    }
  }
  private startSynchronization<T>(
    resource: LocalResource<T>,
    force: boolean,
  ): Promise<void> {
    const previous = this.refreshes.get(resource.id);
    this.refreshes.set(resource.id, {
      feature: resource.feature,
      status: "running",
      due: 0,
      failures: previous?.failures ?? 0,
    });
    const epoch = this.epoch;
    const revision = this.refreshRevisionFor(resource.feature, resource.id);
    let work: Promise<void>;
    work = (async () => {
      try {
        const context = await this.context();
        if (epoch !== this.epoch) throw new LocalDataError("retired");
        await resource.synchronize({ ...context, refreshRequested: force });
        if (epoch !== this.epoch) return;
        const invalidated =
          revision !== this.refreshRevisionFor(resource.feature, resource.id);
        this.refreshes.set(resource.id, {
          feature: resource.feature,
          status: "idle",
          due: invalidated
            ? 0
            : this.now() +
              (resource.refreshMs ?? LOCAL_DATA_LIMITS.metadataRefreshMs),
          failures: 0,
        });
        if (invalidated) this.wakeSoon();
      } catch (error) {
        if (epoch !== this.epoch) return;
        const failures = (previous?.failures ?? 0) + 1;
        this.refreshes.set(resource.id, {
          feature: resource.feature,
          status: "failed",
          due:
            this.now() +
            Math.min(300_000, 1000 * 2 ** Math.min(failures, 8)) *
              (0.8 + Math.random() * 0.4),
          failures,
        });
        throw error;
      } finally {
        if (epoch === this.epoch) this.flights.delete(resource.id);
        this.emit();
      }
    })();
    this.flights.set(resource.id, { work, revision });
    this.emit();
    return work;
  }
  async write(batch: LocalBatch) {
    const result = await (await this.context()).commit(batch);
    if (batch.operation) void this.flush().catch(() => undefined);
    return result;
  }
  registerCommand(command: LocalCommand) {
    this.featureRegistry?.registry.commandOwner(
      command.id,
      this.featureRegistry.platform,
    );
    if (this.commands.has(command.id)) throw new LocalDataError("invalid-data");
    this.commands.set(command.id, command);
  }
  registerRecipe(recipe: PreparationRecipe) {
    if (
      this.featureRegistry &&
      this.featureRegistry.registry.get(
        recipe.feature,
        this.featureRegistry.platform,
      ).preparation.mode !== "coordinated"
    ) {
      throw new LocalDataError("invalid-data");
    }
    if (this.recipes.has(recipe.id)) throw new LocalDataError("invalid-data");
    this.recipes.set(recipe.id, recipe);
    this.wakeSoon();
    return () => {
      this.recipes.delete(recipe.id);
      this.recipeDue.delete(recipe.id);
    };
  }
  /** Reachability belongs to the selected source. Loopback remains enabled when
   * only internet connectivity disappears. Foreground owner supplies this flag. */
  setAvailable(available: boolean, localPreparation = available) {
    const changed = this.enabled !== available;
    this.enabled = available;
    this.localPreparationEnabled = localPreparation;
    if (!available && this.replayTimer) {
      clearTimeout(this.replayTimer);
      this.replayTimer = undefined;
    }
    if (available || localPreparation) this.wakeSoon();
    if (changed) this.emit();
  }
  /** Yield bandwidth without taking foreground reads or command replay offline.
   * An already running batch owns its result. Each caller releases only its hold. */
  deferNetworkPreparation() {
    const hold = Symbol();
    this.networkPreparationHolds.add(hold);
    return () => {
      if (
        this.networkPreparationHolds.delete(hold) &&
        !this.networkPreparationHolds.size
      )
        this.wakeSoon();
    };
  }
  private canPrepare(recipe: PreparationRecipe) {
    if (this.networkPreparationHolds.size && !recipe.localOnly) return false;
    return this.enabled || (this.localPreparationEnabled && recipe.localOnly);
  }
  canSynchronize() {
    return this.enabled && this.admission !== null;
  }
  wakeRecipe(id: string) {
    this.recipeDue.delete(id);
    this.wakeSoon();
  }
  private wakeSoon() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.wake();
  }
  wake() {
    if (
      this.timer ||
      (!this.enabled && !this.localPreparationEnabled) ||
      !this.admission
    )
      return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.prepare();
    }, 250);
  }
  private async prepare() {
    if ((!this.enabled && !this.localPreparationEnabled) || !this.admission)
      return;
    void this.flush().catch(() => undefined);
    const epoch = this.epoch;
    for (const kind of ["metadata", "asset"] as const) {
      if (this.preparation.has(kind)) continue;
      const recipe = [...this.recipes.values()].find(
        (item) =>
          item.kind === kind &&
          this.canPrepare(item) &&
          (this.recipeDue.get(item.id) ?? 0) <= this.now(),
      );
      if (!recipe) continue;
      const revision = this.refreshRevisionFor(recipe.feature, recipe.id);
      this.preparation.add(kind);
      // Move selected recipe to the tail: one large collection cannot starve peers.
      this.recipes.delete(recipe.id);
      this.recipes.set(recipe.id, recipe);
      void (async () => {
        try {
          const context = await this.context();
          if (epoch !== this.epoch || !this.canPrepare(recipe)) return;
          const more = await recipe.run(context);
          if (epoch === this.epoch)
            this.recipeDue.set(
              recipe.id,
              revision !== this.refreshRevisionFor(recipe.feature, recipe.id)
                ? 0
                : typeof more === "object"
                  ? more.nextRunAt
                  : this.now() +
                    (more
                      ? 1000
                      : (recipe.refreshMs ??
                        LOCAL_DATA_LIMITS.metadataRefreshMs)),
            );
        } catch {
          if (epoch === this.epoch)
            this.recipeDue.set(
              recipe.id,
              this.now() + 30_000 + Math.random() * 5000,
            );
        } finally {
          this.preparation.delete(kind);
          // The idle poll must not hold due peers behind a finished batch. Release
          // the slot and schedule the next bounded turn, preserving recipe due dates.
          if (epoch === this.epoch) this.wakeSoon();
          else this.wake();
        }
      })();
    }
    // Honor the next eligible due time instead of adding a five-second idle
    // poll to every continuation. In-flight kinds wake us when they release.
    const due = Math.min(
      ...[...this.recipes.values()]
        .filter(
          (recipe) =>
            this.canPrepare(recipe) && !this.preparation.has(recipe.kind),
        )
        .map((recipe) => this.recipeDue.get(recipe.id) ?? 0),
    );
    if (Number.isFinite(due) && !this.timer)
      this.timer = setTimeout(
        () => {
          this.timer = undefined;
          void this.prepare();
        },
        Math.max(250, due - this.now()),
      );
  }
  flush(): Promise<void> {
    if (this.replay) return this.replay;
    const admission = this.admission;
    if (!this.enabled || !admission) return Promise.resolve();
    let retryAt = Infinity;
    const work = (async () => {
      const storage = await this.storage();
      const context = this.scopedContext(admission, storage);
      const blockedEntities = new Set<string>();
      const batchSize = 100;
      const operations = await storage.operations(context.scope, batchSize);
      if (context.signal.aborted) return;
      // Keep retry bookkeeping bounded to this pending batch. Peer receipts and
      // quarantines may have retired operations since our last turn.
      const pending = new Set(operations.map((operation) => operation.id));
      for (const id of this.replayRetries.keys()) {
        if (!pending.has(id)) this.replayRetries.delete(id);
      }
      for (const operation of operations) {
        if (context.signal.aborted || !this.enabled) return;
        const key = `${operation.collection}\0${operation.entityId}`;
        if (blockedEntities.has(key)) continue;
        const retry = this.replayRetries.get(operation.id);
        if (retry && retry.due > this.now()) {
          retryAt = Math.min(retryAt, retry.due);
          blockedEntities.add(key);
          continue;
        }
        const command = this.commands.get(operation.command);
        if (!command) {
          blockedEntities.add(key);
          continue;
        }
        try {
          // Bound execute even when transport ignores abort. The child context
          // shares the captured admission/generation, with pre/post storage fences.
          // Already-started transactions still complete atomically on their owner.
          const response = await runWithRequestDeadline(
            (signal) =>
              command.execute(
                operation,
                this.scopedContext(admission, storage, signal),
              ),
            LOCAL_DATA_LIMITS.commandExecutionMs,
            context.signal,
          );
          if (context.signal.aborted) return;
          if (response.status === "acknowledged") {
            await context.commit({
              origin: "remote",
              upserts: response.records,
              checkpoint: response.checkpoint,
              ...(response.ifCheckpoint
                ? { ifCheckpoint: response.ifCheckpoint }
                : {}),
              receipt: { id: operation.id, sequence: operation.sequence },
            });
          } else {
            await storage.quarantine(
              context.scope,
              operation.id,
              response.status,
            );
            blockedEntities.add(key);
          }
          this.replayRetries.delete(operation.id);
          // A long offline session can fill the page with superseded ticks.
          // Read the next page only if this one actually retired some work.
          if (operations.length === batchSize) this.replayRequested = true;
        } catch {
          if (context.signal.aborted) return;
          // Every preparation turn and local write can flush. Back off the
          // unchanged intent here, not only on the background preparation timer.
          const failures = (retry?.failures ?? 0) + 1;
          const due =
            this.now() +
            Math.min(
              300_000,
              1000 * 2 ** Math.min(failures, 9) * (0.8 + Math.random() * 0.4),
            );
          this.replayRetries.set(operation.id, { failures, due });
          retryAt = Math.min(retryAt, due);
          blockedEntities.add(key);
        }
      }
    })().finally(() => {
      if (this.replay !== work) return;
      this.replay = undefined;
      if (this.replayRequested) {
        this.replayRequested = false;
        void this.flush().catch(() => undefined);
      } else if (this.enabled && this.admission === admission) {
        // A quiet foreground app may have no preparation due for minutes.
        // Retry only the pending work, without waking any metadata owners.
        if (this.replayTimer) clearTimeout(this.replayTimer);
        this.replayTimer = Number.isFinite(retryAt)
          ? setTimeout(
              () => {
                this.replayTimer = undefined;
                void this.flush().catch(() => undefined);
              },
              Math.max(0, retryAt - this.now()),
            )
          : undefined;
      }
    });
    this.replay = work;
    return work;
  }
  async restrict(scope: string) {
    if (this.admission?.scope === scope) this.retire();
    await (await this.storage()).restrict(scope);
    this.emit();
  }
  dispose() {
    this.retire();
    this.unsubscribe?.();
    this.cacheSubscription?.();
    this.listeners.clear();
  }
}
/** Imperative entry points share the same durable-read/independent-sync rule as
 * observers. A refresh error never invalidates an already committed value. */
export async function readLocalResource<T>(
  runtime: LocalDataRuntime,
  resource: LocalResource<T>,
  options: {
    localOnly?: boolean;
    refresh?: boolean;
    signal?: AbortSignal;
  } = {},
): Promise<T> {
  const context = await runtime.context();
  if (options.signal?.aborted) throw new LocalDataError("retired");
  let saved: Awaited<ReturnType<typeof resource.read>>;
  try {
    saved = await resource.read(context);
  } catch (error) {
    if (
      !options.refresh ||
      options.localOnly ||
      !(error instanceof LocalDataError) ||
      error.code !== "restricted"
    )
      throw error;
    saved = { complete: false };
  }
  // A local read can finish after navigation or after a new scope is bound.
  // Never start synchronization for that resource under a replacement owner.
  if (context.signal.aborted || options.signal?.aborted)
    throw new LocalDataError("retired");
  if (!options.localOnly) {
    const refresh = runtime.synchronize(resource, options.refresh);
    if (saved.data === undefined || options.refresh) await refresh;
    else void refresh.catch(() => undefined);
  }
  if (context.signal.aborted || options.signal?.aborted)
    throw new LocalDataError("retired");
  if (saved.data !== undefined && !options.refresh) return saved.data;
  const updated = await resource.read(context);
  if (updated.data === undefined) throw new LocalDataError("missing");
  return updated.data;
}
const runtimes = new WeakMap<ClientReadCache, LocalDataRuntime>();
let activeRuntime: LocalDataRuntime | undefined;
export function bindLocalDataRuntime(
  cache: ClientReadCache,
  open: () => Promise<LocalDataStorage>,
) {
  let runtime = runtimes.get(cache);
  if (!runtime) {
    runtime = new LocalDataRuntime(open);
    runtimes.set(cache, runtime);
    runtime.attach(cache);
  }
  activeRuntime = runtime;
  return runtime;
}
export function getLocalDataRuntime(cache?: ClientReadCache) {
  return cache ? runtimes.get(cache) : activeRuntime;
}
