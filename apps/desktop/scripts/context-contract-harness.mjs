import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_POLL_MS = 50;
const MAX_CAPTURED_UPDATES = 100;

function withoutVolatileActivity(activity) {
  if (!activity) return null;
  return {
    domain: activity.domain,
    activity: activity.activity,
    title: activity.title,
    source: {
      producerId: activity.source?.producerId,
      producerInstanceId: activity.source?.producerInstanceId,
      sourceId: activity.source?.sourceId,
      platform: activity.source?.platform,
      role: activity.source?.role,
      attention: activity.source?.attention,
    },
    resource: activity.resource,
    state: activity.state,
  };
}

function withoutVolatileSource(source) {
  if (!source) return null;
  return {
    ownerId: source.ownerId,
    role: source.role,
    attention: source.attention,
    signature: source.signature,
    producerId: source.producerId,
    producerInstanceId: source.producerInstanceId,
    contribution: source.contribution
      ? {
          id: source.contribution.id,
          platform: source.contribution.platform,
          domain: source.contribution.domain,
          activity: source.contribution.activity,
          title: source.contribution.title,
          priority: source.contribution.priority,
          resource: source.contribution.resource,
          state: source.contribution.state,
          metadata: source.contribution.metadata,
        }
      : undefined,
  };
}

function fingerprint(value) {
  return JSON.stringify(value ?? null);
}

function withoutVolatileSources(sources) {
  return [...(sources ?? [])]
    .map(withoutVolatileSource)
    .sort((left, right) =>
      `${left?.producerId}:${left?.producerInstanceId}:${left?.ownerId}`.localeCompare(
        `${right?.producerId}:${right?.producerInstanceId}:${right?.ownerId}`,
      ),
    );
}

function withoutVolatileCompanions(companions) {
  return [...(companions ?? [])]
    .map(withoutVolatileActivity)
    .sort((left, right) =>
      `${left?.source?.producerId}:${left?.source?.sourceId}`.localeCompare(
        `${right?.source?.producerId}:${right?.source?.sourceId}`,
      ),
    );
}

export function diffActivityStates(before, after) {
  const beforeFactIds = new Set(
    (before?.recentFacts ?? []).map((fact) => fact.id),
  );
  const beforeRecentItemIds = new Set(
    (before?.context?.recent ?? []).map((item) => item.id),
  );
  const newFacts = (after?.recentFacts ?? []).filter(
    (fact) => !beforeFactIds.has(fact.id),
  );
  const newRecentItems = (after?.context?.recent ?? []).filter(
    (item) => !beforeRecentItemIds.has(item.id),
  );
  const primaryChanged =
    fingerprint(withoutVolatileActivity(before?.context?.ongoing?.primary)) !==
    fingerprint(withoutVolatileActivity(after?.context?.ongoing?.primary));
  const companionsChanged =
    fingerprint(
      withoutVolatileCompanions(before?.context?.ongoing?.companions),
    ) !==
    fingerprint(withoutVolatileCompanions(after?.context?.ongoing?.companions));
  const sourcesChanged =
    fingerprint(withoutVolatileSources(before?.sources)) !==
    fingerprint(withoutVolatileSources(after?.sources));
  const coverageGapChanged =
    fingerprint(before?.coverageGap) !== fingerprint(after?.coverageGap);

  return {
    primaryChanged,
    companionsChanged,
    sourcesChanged,
    coverageGapChanged,
    newFacts,
    newRecentItems,
    meaningful:
      primaryChanged ||
      companionsChanged ||
      sourcesChanged ||
      coverageGapChanged ||
      newFacts.length > 0 ||
      newRecentItems.length > 0,
  };
}

function matchesExpectation(after, delta, expectation = {}) {
  const primary = after?.context?.ongoing?.primary;
  const expectedPrimary = expectation.primary;
  if (expectedPrimary) {
    if (
      expectedPrimary.sourceId !== undefined &&
      primary?.source?.sourceId !== expectedPrimary.sourceId
    ) {
      return false;
    }
    if (
      expectedPrimary.domain !== undefined &&
      primary?.domain !== expectedPrimary.domain
    ) {
      return false;
    }
    if (
      expectedPrimary.activity !== undefined &&
      primary?.activity !== expectedPrimary.activity
    ) {
      return false;
    }
    if (
      expectedPrimary.resourceId !== undefined &&
      primary?.resource?.id !== expectedPrimary.resourceId
    ) {
      return false;
    }
  }

  const expectedSource = expectation.source;
  if (expectedSource) {
    const matches = (after?.sources ?? []).some(
      (source) =>
        (expectedSource.ownerId === undefined ||
          source.ownerId === expectedSource.ownerId) &&
        (expectedSource.domain === undefined ||
          source.contribution?.domain === expectedSource.domain) &&
        (expectedSource.activity === undefined ||
          source.contribution?.activity === expectedSource.activity) &&
        (expectedSource.resourceId === undefined ||
          source.contribution?.resource?.id === expectedSource.resourceId),
    );
    if (!matches) return false;
  }

  const newFactTypes = new Set(delta.newFacts.map((fact) => fact.type));
  if (expectation.factTypes?.some((type) => !newFactTypes.has(type))) {
    return false;
  }
  const availableRecentTypes = new Set(
    (after?.context?.recent ?? []).map((item) => item.type),
  );
  if (
    expectation.recentItemTypes?.some((type) => !availableRecentTypes.has(type))
  ) {
    return false;
  }
  if (
    expectation.coverageGapActive !== undefined &&
    after?.coverageGap?.active !== expectation.coverageGapActive
  ) {
    return false;
  }
  return true;
}

function safeArtifactName(label) {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

export function createActivityContractHarness({
  inspector,
  artifactDir,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  pollMs = DEFAULT_POLL_MS,
}) {
  let started = false;

  const read = () =>
    inspector.evaluate(() => window.noQuitLingoContextInspector.getState());

  const readUpdates = () =>
    inspector.evaluate(() => window.__noQuitLingoActivityContractUpdates ?? []);

  const writeFailureArtifacts = async (label, payload) => {
    if (!artifactDir) return;
    mkdirSync(artifactDir, { recursive: true });
    const name = safeArtifactName(label) || "activity-contract";
    writeFileSync(
      join(artifactDir, `${name}.json`),
      `${JSON.stringify(payload, null, 2)}\n`,
      "utf8",
    );
    await inspector
      .screenshot({
        path: join(artifactDir, `${name}.png`),
        omitBackground: true,
      })
      .catch(() => undefined);
  };

  return {
    async start() {
      if (started) return;
      await inspector.evaluate((maxUpdates) => {
        window.__noQuitLingoActivityContractUnsubscribe?.();
        window.__noQuitLingoActivityContractUpdates = [];
        window.__noQuitLingoActivityContractUnsubscribe =
          window.noQuitLingoContextInspector.subscribe((state) => {
            const updates = window.__noQuitLingoActivityContractUpdates ?? [];
            updates.push(state);
            if (updates.length > maxUpdates) {
              updates.splice(0, updates.length - maxUpdates);
            }
            window.__noQuitLingoActivityContractUpdates = updates;
          });
      }, MAX_CAPTURED_UPDATES);
      started = true;
    },
    read,
    async act(label, action, expectation = {}) {
      if (!started) {
        throw new Error(
          "Activity contract harness must be started before act().",
        );
      }
      const before = await read();
      await inspector.evaluate(() => {
        window.__noQuitLingoActivityContractUpdates = [];
      });
      await action();

      const deadline = Date.now() + (expectation.timeoutMs ?? timeoutMs);
      let after = before;
      let delta = diffActivityStates(before, after);
      let updates = [];
      while (Date.now() <= deadline) {
        after = await read();
        delta = diffActivityStates(before, after);
        updates = await readUpdates();
        const customMatch = expectation.assert
          ? await expectation.assert({ before, after, delta, updates })
          : true;
        if (
          delta.meaningful &&
          matchesExpectation(after, delta, expectation) &&
          customMatch !== false
        ) {
          return { label, before, after, delta, updates };
        }
        await new Promise((resolve) => setTimeout(resolve, pollMs));
      }

      const failure = {
        label,
        expectation,
        before,
        after,
        delta,
        updates,
      };
      await writeFailureArtifacts(label, failure);
      throw new Error(
        `Activity contract failed for "${label}": the action did not produce the required meaningful Current Activity change.\n${JSON.stringify(
          {
            expected: expectation,
            primaryChanged: delta.primaryChanged,
            companionsChanged: delta.companionsChanged,
            sourcesChanged: delta.sourcesChanged,
            coverageGapChanged: delta.coverageGapChanged,
            newFactTypes: delta.newFacts.map((fact) => fact.type),
            newRecentItemTypes: delta.newRecentItems.map((item) => item.type),
          },
          null,
          2,
        )}`,
      );
    },
    async stop() {
      if (!started) return;
      await inspector
        .evaluate(() => {
          window.__noQuitLingoActivityContractUnsubscribe?.();
          delete window.__noQuitLingoActivityContractUnsubscribe;
          delete window.__noQuitLingoActivityContractUpdates;
        })
        .catch(() => undefined);
      started = false;
    },
  };
}
