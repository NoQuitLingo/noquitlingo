import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_POLL_MS = 50;
const MAX_CAPTURED_UPDATES = 100;

function withoutVolatileCurrentFields(source) {
  if (!source) return null;
  return {
    ownerId: source.ownerId,
    domain: source.domain,
    role: source.role,
    attention: source.attention,
    producerId: source.producerId,
    producerInstanceId: source.producerInstanceId,
    surface: source.surface
      ? {
          id: source.surface.id,
          kind: source.surface.kind,
          title: source.surface.title,
          priority: source.surface.priority,
          resource: source.surface.resource,
          focus: source.surface.focus,
          metadata: source.surface.metadata,
        }
      : undefined,
  };
}

function fingerprint(value) {
  return JSON.stringify(value ?? null);
}

function withoutVolatileSources(sources) {
  return [...(sources ?? [])]
    .map(withoutVolatileCurrentFields)
    .sort((left, right) =>
      `${left?.producerId}:${left?.producerInstanceId}:${left?.ownerId}`.localeCompare(
        `${right?.producerId}:${right?.producerInstanceId}:${right?.ownerId}`,
      ),
    );
}

export function diffContextStates(before, after) {
  const beforeEventIds = new Set(
    (before?.recentEvents ?? []).map((event) => event.id),
  );
  const beforeSignalIds = new Set(
    (before?.derivedSignals ?? []).map((signal) => signal.id),
  );
  const newEvents = (after?.recentEvents ?? []).filter(
    (event) => !beforeEventIds.has(event.id),
  );
  const newSignals = (after?.derivedSignals ?? []).filter(
    (signal) => !beforeSignalIds.has(signal.id),
  );
  const currentChanged =
    fingerprint(withoutVolatileCurrentFields(before?.activeSource)) !==
    fingerprint(withoutVolatileCurrentFields(after?.activeSource));
  const sourcesChanged =
    fingerprint(withoutVolatileSources(before?.sources)) !==
    fingerprint(withoutVolatileSources(after?.sources));
  const routeChanged = fingerprint(before?.route) !== fingerprint(after?.route);
  const coverageGapChanged =
    fingerprint(before?.coverageGap) !== fingerprint(after?.coverageGap);

  return {
    currentChanged,
    sourcesChanged,
    routeChanged,
    coverageGapChanged,
    newEvents,
    newSignals,
    meaningful:
      currentChanged ||
      sourcesChanged ||
      routeChanged ||
      coverageGapChanged ||
      newEvents.length > 0 ||
      newSignals.length > 0,
  };
}

function matchesExpectation(after, delta, expectation = {}) {
  const active = after?.activeSource;
  const expectedActive = expectation.activeSource;
  if (expectedActive) {
    if (
      expectedActive.ownerId !== undefined &&
      active?.ownerId !== expectedActive.ownerId
    ) {
      return false;
    }
    if (
      expectedActive.domain !== undefined &&
      active?.domain !== expectedActive.domain
    ) {
      return false;
    }
    if (
      expectedActive.surfaceKind !== undefined &&
      active?.surface?.kind !== expectedActive.surfaceKind
    ) {
      return false;
    }
    if (
      expectedActive.resourceId !== undefined &&
      active?.surface?.resource?.id !== expectedActive.resourceId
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
          source.domain === expectedSource.domain) &&
        (expectedSource.surfaceKind === undefined ||
          source.surface?.kind === expectedSource.surfaceKind) &&
        (expectedSource.resourceId === undefined ||
          source.surface?.resource?.id === expectedSource.resourceId),
    );
    if (!matches) return false;
  }

  const newEventTypes = new Set(delta.newEvents.map((event) => event.type));
  if (
    expectation.eventTypes?.some((eventType) => !newEventTypes.has(eventType))
  ) {
    return false;
  }
  const newSignalTypes = new Set(delta.newSignals.map((signal) => signal.type));
  if (
    expectation.signalTypes?.some(
      (signalType) => !newSignalTypes.has(signalType),
    )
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

export function createContextContractHarness({
  inspector,
  artifactDir,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  pollMs = DEFAULT_POLL_MS,
}) {
  let started = false;

  const read = () =>
    inspector.evaluate(() => window.lumoraContextInspector.getState());

  const readUpdates = () =>
    inspector.evaluate(() => window.__lumoraContextContractUpdates ?? []);

  const writeFailureArtifacts = async (label, payload) => {
    if (!artifactDir) return;
    mkdirSync(artifactDir, { recursive: true });
    const name = safeArtifactName(label) || "context-contract";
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
        window.__lumoraContextContractUnsubscribe?.();
        window.__lumoraContextContractUpdates = [];
        window.__lumoraContextContractUnsubscribe =
          window.lumoraContextInspector.subscribe((state) => {
            const updates = window.__lumoraContextContractUpdates ?? [];
            updates.push(state);
            if (updates.length > maxUpdates) {
              updates.splice(0, updates.length - maxUpdates);
            }
            window.__lumoraContextContractUpdates = updates;
          });
      }, MAX_CAPTURED_UPDATES);
      started = true;
    },
    read,
    async act(label, action, expectation = {}) {
      if (!started) {
        throw new Error(
          "Context contract harness must be started before act().",
        );
      }
      const before = await read();
      await inspector.evaluate(() => {
        window.__lumoraContextContractUpdates = [];
      });
      await action();

      const deadline = Date.now() + (expectation.timeoutMs ?? timeoutMs);
      let after = before;
      let delta = diffContextStates(before, after);
      let updates = [];
      while (Date.now() <= deadline) {
        after = await read();
        delta = diffContextStates(before, after);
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
        `Context contract failed for "${label}": the action did not produce the required meaningful Context change.\n${JSON.stringify(
          {
            expected: expectation,
            currentChanged: delta.currentChanged,
            sourcesChanged: delta.sourcesChanged,
            routeChanged: delta.routeChanged,
            coverageGapChanged: delta.coverageGapChanged,
            newEventTypes: delta.newEvents.map((event) => event.type),
            newSignalTypes: delta.newSignals.map((signal) => signal.type),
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
          window.__lumoraContextContractUnsubscribe?.();
          delete window.__lumoraContextContractUnsubscribe;
          delete window.__lumoraContextContractUpdates;
        })
        .catch(() => undefined);
      started = false;
    },
  };
}
