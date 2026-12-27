import {
  ApiError,
  authService,
  contentAnnotationsApi,
  type PdfAnnotationCommand,
  type PdfAnnotationResponse,
} from "@noquitlingo/api";
import {
  assertPdfAnnotationDocument,
  isPdfAnnotationClientId,
  isPdfAnnotationId,
  parsePdfAnnotation,
  parsePdfAnnotationInput,
  type PdfAnnotation,
  type PdfAnnotationCursor,
  type PdfAnnotationId,
  type PdfAnnotationInput,
  type PdfAnnotationList,
  type PdfAnnotationsPort,
} from "../../pdfAnnotations/contracts";
import { newLocalEvidenceId } from "../identity";
import {
  LocalDataError,
  normalizeLocalSearch,
  type LocalCheckpoint,
  type LocalReadContext,
  type LocalRecord,
  type LocalResource,
} from "../contracts";
import { projectedRecord, readRecord } from "../records";
import { defineFeatureData } from "../registry";
import { getLocalDataRuntime, type LocalDataRuntime } from "../runtime";

export const annotationsData = defineFeatureData({
  id: "pdf-annotations",
  preparation: {
    mode: "coordinated",
    owner: "registerPdfAnnotations",
    detail:
      "Read the opened PDF locally, then sweep its exact revision in bounded pages including tombstones; native WebViews delegate to this owner.",
  },
  resources: [
    {
      id: "highlights",
      policy: "synced-records",
      owner: "pdf-annotations",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
  ],
  commands: [
    { id: "annotations.edit", mode: "local", owner: "pdf-annotations" },
  ],
});
const collection = "pdf-annotations" as const;
const documentKey = (sourceId: string, revision: string) =>
  JSON.stringify([sourceId, revision]);
const syncId = (key: string) => `annotations:sync:${key}`;
const editsId = (key: string) => `annotations:edits:${key}`;
const admissionId = (key: string) => `annotations:admission:${key}`;
const entityId = (id: PdfAnnotationId) =>
  typeof id === "number" ? `server:${id}` : id;
const editMarker = (key: string, snapshot: string): LocalCheckpoint => ({
  id: editsId(key),
  recipe: 1,
  cursor: null,
  snapshot,
  coverage: "complete",
  synchronizedAt: Date.now(),
});
async function readSync(
  context: LocalReadContext,
  key: string,
): Promise<LocalCheckpoint | undefined> {
  return (await readRecord(context, "resource-snapshots", syncId(key)))
    ?.value as unknown as LocalCheckpoint | undefined;
}
function annotationRecord(annotation: PdfAnnotation) {
  // Recheck the retained budget after local status/tombstone changes as well.
  return projectedRecord(
    collection,
    entityId(annotation.id),
    parsePdfAnnotation(annotation),
    {
      parent: documentKey(annotation.source_id, annotation.document_revision!),
      revision: annotation.document_revision!,
      order: entityId(annotation.id),
      search: normalizeLocalSearch(annotation.text).slice(0, 16_384),
    },
  );
}
function savedAnnotation(row: LocalRecord): PdfAnnotation {
  const annotation = parsePdfAnnotation(row.value);
  // The journal receipt is authoritative for acceptance. A replay never writes
  // an old create projection over a subsequent local or synchronized deletion.
  return annotation.status === "pending" && !row.pendingOperation
    ? { ...annotation, status: "saved" }
    : annotation;
}
function serverAnnotation(
  input: PdfAnnotationResponse,
  sourceId: string,
  revision: string,
  subject: string,
): PdfAnnotation {
  if (
    !input ||
    !Number.isSafeInteger(input.id) ||
    input.id < 1 ||
    input.source_id !== sourceId ||
    input.document_revision !== revision ||
    input.user_id !== subject
  )
    throw new LocalDataError("invalid-data");
  return parsePdfAnnotation({
    ...input,
    id: input.client_id ? `client:${input.client_id}` : input.id,
    status: "saved",
  });
}
/** The saved AccountProfile UUID partitions storage; it is NOT a server owner.
 * Capture admission before subject storage waits, including A -> B -> A. This
 * lookup never verifies over HTTP or derives identity from an annotation/token. */
async function verifiedAnnotationOwner(context: LocalReadContext) {
  const guard = authService.captureLocalAdmissionGuard();
  const check = () => {
    if (
      !guard() ||
      context.signal.aborted ||
      authService.getSessionScope() !== context.scope
    )
      throw new LocalDataError("retired");
  };
  check();
  try {
    const subject = await authService.getVerifiedLocalSubject(
      context.scope,
      context.signal,
    );
    check();
    if (!subject) throw new LocalDataError("restricted");
    return { subject, check };
  } catch (error) {
    check();
    throw error instanceof LocalDataError
      ? error
      : new LocalDataError("restricted");
  }
}
async function fence(context: LocalReadContext, key: string) {
  return {
    id: editsId(key),
    snapshot: (await context.checkpoint(editsId(key)))?.snapshot ?? null,
  };
}
async function assertWritable(context: LocalReadContext, key: string) {
  const admission = (
    await readRecord(context, "resource-snapshots", admissionId(key))
  )?.value as { state?: string } | undefined;
  if (admission?.state === "restricted" || admission?.state === "conflict")
    throw new LocalDataError(admission.state);
}
async function readPage(
  context: LocalReadContext,
  sourceId: string,
  revision: string,
  after?: PdfAnnotationCursor,
): Promise<PdfAnnotationList> {
  const key = documentKey(sourceId, revision);
  const marker = await readSync(context, key);
  const page = await context.query({
    collection,
    parent: key,
    after,
    limit: 16,
  });
  const items: PdfAnnotation[] = [];
  let chars = 0,
    consumed = 0;
  for (const row of page.records) {
    const annotation = savedAnnotation(row);
    const visible =
      !annotation.deleted_at ||
      annotation.status === "conflict" ||
      annotation.status === "restricted";
    const size = visible ? JSON.stringify(annotation).length : 0;
    if (consumed && chars + size > 256 * 1024) break;
    if (visible) items.push(annotation);
    chars += size;
    consumed++;
  }
  const last = page.records[consumed - 1];
  const admission = (
    await readRecord(context, "resource-snapshots", admissionId(key))
  )?.value as { state?: string } | undefined;
  return {
    items,
    complete: marker?.coverage === "complete" && admission?.state === "ready",
    next:
      consumed < page.records.length && last
        ? { order: last.order, id: last.id }
        : page.next,
    ...(admission?.state === "conflict" || admission?.state === "restricted"
      ? { issue: admission.state }
      : {}),
  };
}
export function pdfAnnotationsResource(
  sourceId: string,
  revision: string,
): LocalResource<PdfAnnotationList> {
  assertPdfAnnotationDocument(sourceId, revision);
  const key = documentKey(sourceId, revision),
    id = syncId(key);
  return {
    id,
    feature: "pdf-annotations",
    collections: [collection],
    async read(context) {
      const data = await readPage(context, sourceId, revision);
      return { data, complete: data.complete };
    },
    async synchronize(context) {
      const owner = await verifiedAnnotationOwner(context);
      const expected = await fence(context, key),
        checkpoint = await readSync(context, key);
      const after =
        checkpoint?.coverage === "partial" && checkpoint.snapshot === null
          ? Number((checkpoint.cursor as { after: number | null })?.after) ||
            undefined
          : undefined;
      try {
        owner.check();
        const page = await contentAnnotationsApi.sync(
          sourceId,
          revision,
          after,
          { signal: context.signal },
        );
        owner.check();
        if (
          !page ||
          !Array.isArray(page.items) ||
          page.items.length > 100 ||
          (page.next_id !== null &&
            (!Number.isSafeInteger(page.next_id) ||
              page.next_id <= (after ?? 0) ||
              page.next_id !== page.items.at(-1)?.id))
        )
          throw new LocalDataError("invalid-data");
        let previous = after ?? 0;
        const upserts: LocalRecord[] = [];
        for (const item of page.items) {
          if (item.id <= previous) throw new LocalDataError("invalid-data");
          previous = item.id;
          const annotation = serverAnnotation(
            item,
            sourceId,
            revision,
            owner.subject,
          );
          const existing = await readRecord(
            context,
            collection,
            entityId(annotation.id),
          );
          // Geometry is immutable and deletion is terminal. A stale page cannot
          // resurrect an acknowledged tombstone, even across concurrent readers.
          if (
            existing &&
            savedAnnotation(existing).deleted_at &&
            !annotation.deleted_at
          )
            continue;
          upserts.push(annotationRecord(annotation));
        }
        upserts.push(
          projectedRecord("resource-snapshots", admissionId(key), {
            state: "ready",
          }),
          projectedRecord("resource-snapshots", id, {
            id,
            recipe: 1,
            cursor: { after: page.next_id },
            snapshot: null,
            coverage: page.next_id === null ? "complete" : "partial",
            synchronizedAt: Date.now(),
          }),
        );
        owner.check();
        await context.commit({
          origin: "remote",
          ifCheckpoint: expected,
          upserts,
          checkpoint: editMarker(key, `${newLocalEvidenceId()}:sync`),
        });
      } catch (error) {
        if (
          error instanceof ApiError &&
          [403, 404, 409, 410, 422].includes(error.status)
        ) {
          const status = [403, 404, 410].includes(error.status)
            ? "restricted"
            : "conflict";
          // Admission and its edit fence change in ONE transaction. A local
          // write that read the previous admission must not cross this denial.
          owner.check();
          await context.commit({
            origin: "local",
            ifCheckpoint: expected,
            upserts: [
              projectedRecord("resource-snapshots", admissionId(key), {
                state: status,
              }),
            ],
            checkpoint: editMarker(key, `${newLocalEvidenceId()}:${status}`),
          });
        }
        throw error;
      }
    },
  };
}

const flights = new WeakMap<LocalDataRuntime, Map<string, Promise<unknown>>>();
function serialize<T>(
  runtime: LocalDataRuntime,
  key: string,
  work: (context: LocalReadContext) => Promise<T>,
): Promise<T> {
  const guard = authService.captureLocalAdmissionGuard(),
    admission = runtime.getAdmission();
  const map = flights.get(runtime) ?? new Map<string, Promise<unknown>>();
  flights.set(runtime, map);
  const result = (map.get(key) ?? Promise.resolve())
    .catch(() => undefined)
    .then(async () => {
      const context = await runtime.context();
      if (
        !guard() ||
        (admission && admission.epoch !== runtime.getAdmission()?.epoch)
      )
        throw new LocalDataError("retired");
      return work(context);
    })
    .finally(() => {
      if (map.get(key) === result) map.delete(key);
    });
  map.set(key, result);
  return result;
}
export async function createLocalPdfAnnotation(
  clientId: string,
  input: PdfAnnotationInput,
  runtime = getLocalDataRuntime(),
): Promise<PdfAnnotation> {
  if (!runtime)
    return Promise.reject(new LocalDataError("storage-unavailable"));
  if (!isPdfAnnotationClientId(clientId))
    return Promise.reject(new LocalDataError("invalid-data"));
  const value = parsePdfAnnotationInput(input),
    key = documentKey(value.source_id, value.document_revision);
  return serialize(runtime, key, async (context) => {
    const owner = await verifiedAnnotationOwner(context);
    const expected = await fence(context, key);
    await assertWritable(context, key);
    const id = `client:${clientId}`,
      existing = await readRecord(context, collection, id);
    owner.check();
    if (existing) {
      const annotation = savedAnnotation(existing);
      if (
        JSON.stringify(parsePdfAnnotationInput(annotation)) !==
          JSON.stringify(value) ||
        annotation.deleted_at
      )
        throw new LocalDataError("conflict");
      if (
        annotation.status === "restricted" ||
        annotation.status === "conflict"
      )
        throw new LocalDataError(annotation.status);
      return annotation;
    }
    const time = new Date().toISOString();
    const annotation: PdfAnnotation = {
      ...value,
      id,
      client_id: clientId,
      user_id: owner.subject,
      created_at: time,
      updated_at: time,
      deleted_at: null,
      status: "pending",
    };
    const command: PdfAnnotationCommand = {
      action: "create",
      client_id: clientId,
      value,
    };
    await context.commit({
      origin: "local",
      ifCheckpoint: expected,
      checkpoint: editMarker(key, clientId),
      upserts: [annotationRecord(annotation)],
      operation: {
        id: clientId,
        command: "annotations.edit",
        collection,
        entityId: id,
        basis: value.document_revision,
        payload: projectedRecord(collection, id, command).value,
      },
    });
    void runtime.flush().catch(() => undefined);
    return annotation;
  });
}
export async function removeLocalPdfAnnotation(
  sourceId: string,
  revision: string,
  id: PdfAnnotationId,
  runtime = getLocalDataRuntime(),
): Promise<void> {
  if (!runtime)
    return Promise.reject(new LocalDataError("storage-unavailable"));
  assertPdfAnnotationDocument(sourceId, revision);
  if (!isPdfAnnotationId(id))
    return Promise.reject(new LocalDataError("invalid-data"));
  const key = documentKey(sourceId, revision);
  return serialize(runtime, key, async (context) => {
    const owner = await verifiedAnnotationOwner(context);
    const expected = await fence(context, key);
    await assertWritable(context, key);
    const existing = await readRecord(context, collection, entityId(id));
    owner.check();
    if (!existing || existing.parent !== key)
      throw new LocalDataError("missing");
    const annotation = savedAnnotation(existing);
    if (annotation.status === "conflict" || annotation.status === "restricted")
      throw new LocalDataError(annotation.status);
    if (annotation.deleted_at) return;
    const operationId = newLocalEvidenceId(),
      time = new Date().toISOString();
    const command: PdfAnnotationCommand = {
      action: "delete",
      source_id: sourceId,
      document_revision: revision,
      ...(typeof id === "number"
        ? { annotation_id: id }
        : { client_id: id.slice(7) }),
    };
    await context.commit({
      origin: "local",
      ifCheckpoint: expected,
      checkpoint: editMarker(key, operationId),
      upserts: [
        annotationRecord({
          ...annotation,
          deleted_at: time,
          updated_at: time,
          status: "pending",
        }),
      ],
      operation: {
        id: operationId,
        command: "annotations.edit",
        collection,
        entityId: entityId(id),
        basis: revision,
        payload: projectedRecord(collection, entityId(id), command).value,
      },
    });
    void runtime.flush().catch(() => undefined);
  });
}

/** The adapter is captured by a single account epoch, including A -> B -> A. */
export function createLocalPdfAnnotationsPort(
  runtime = getLocalDataRuntime(),
): PdfAnnotationsPort {
  if (!runtime) throw new LocalDataError("storage-unavailable");
  const guard = authService.captureLocalAdmissionGuard(),
    admission = runtime.getAdmission();
  if (!admission) throw new LocalDataError("restricted");
  const current = () =>
    guard() && runtime.getAdmission()?.epoch === admission.epoch;
  const check = () => {
    if (!current()) throw new LocalDataError("retired");
  };
  return {
    async list(sourceId, revision, options = {}) {
      check();
      assertPdfAnnotationDocument(sourceId, revision);
      const context = await runtime.context();
      check();
      if (options.signal?.aborted) throw new LocalDataError("retired");
      const result = await readPage(context, sourceId, revision, options.after);
      if (!options.localOnly && !options.after) {
        const key = documentKey(sourceId, revision),
          active = await readRecord(
            context,
            "open-targets",
            "annotations:active",
          );
        if (active?.revision !== key)
          await context.commit({
            origin: "local",
            upserts: [
              projectedRecord(
                "open-targets",
                "annotations:active",
                { sourceId, revision },
                { revision: key },
              ),
            ],
          });
        const work = runtime.synchronize(
          pdfAnnotationsResource(sourceId, revision),
          options.refresh,
        );
        if (options.refresh) await work;
        else void work.catch(() => undefined);
        runtime.wakeRecipe("annotations:active");
      }
      check();
      if (options.signal?.aborted) throw new LocalDataError("retired");
      return options.localOnly || options.after
        ? result
        : readPage(context, sourceId, revision);
    },
    async create(clientId, value) {
      check();
      return createLocalPdfAnnotation(clientId, value, runtime);
    },
    async remove(sourceId, revision, id) {
      check();
      return removeLocalPdfAnnotation(sourceId, revision, id, runtime);
    },
    subscribe(_sourceId, _revision, listener) {
      return runtime.subscribe((change) => {
        if (
          !change ||
          !current() ||
          !change.collections.length ||
          change.collections.includes(collection) ||
          change.collections.includes("resource-snapshots")
        )
          listener();
      });
    },
  };
}
export function registerPdfAnnotations(runtime: LocalDataRuntime) {
  runtime.registerCommand({
    id: "annotations.edit",
    async execute(operation, context) {
      const command = operation.payload as unknown as PdfAnnotationCommand;
      const sourceId =
        command.action === "create"
          ? command.value.source_id
          : command.source_id;
      const revision =
        command.action === "create"
          ? command.value.document_revision
          : command.document_revision;
      const key = documentKey(sourceId, revision);
      const owner = await verifiedAnnotationOwner(context);
      try {
        owner.check();
        const result = await contentAnnotationsApi.replay(
          operation.id,
          command,
          { signal: context.signal },
        );
        owner.check();
        const annotation = serverAnnotation(
          result.annotation,
          sourceId,
          revision,
          owner.subject,
        );
        if (
          result.version !== 1 ||
          result.operation_id !== operation.id ||
          entityId(annotation.id) !== operation.entityId ||
          (command.action === "delete" && !annotation.deleted_at) ||
          (command.action === "create" &&
            JSON.stringify(parsePdfAnnotationInput(annotation)) !==
              JSON.stringify(command.value))
        )
          throw new LocalDataError("invalid-data");
        return {
          status: "acknowledged",
          checkpoint: editMarker(key, `${operation.id}:ack`),
        };
      } catch (error) {
        if (
          error instanceof ApiError &&
          [400, 403, 404, 409, 410, 413, 422].includes(error.status)
        ) {
          const status = [403, 404, 410].includes(error.status)
            ? "restricted"
            : "conflict";
          const expected = await fence(context, key),
            latest = await readRecord(context, collection, operation.entityId);
          owner.check();
          if (latest)
            await context.commit({
              origin: "local",
              ifCheckpoint: expected,
              checkpoint: editMarker(key, `${operation.id}:${status}`),
              upserts: [
                annotationRecord({ ...savedAnnotation(latest), status }),
              ],
            });
          return { status };
        }
        throw error;
      }
    },
  });
  return runtime.registerRecipe({
    id: "annotations:active",
    feature: "pdf-annotations",
    kind: "metadata",
    async run(context) {
      const target = (
        await readRecord(context, "open-targets", "annotations:active")
      )?.value as { sourceId: string; revision: string } | undefined;
      if (!target) return false;
      const resource = pdfAnnotationsResource(target.sourceId, target.revision);
      const key = documentKey(target.sourceId, target.revision),
        checkpoint = await readSync(context, key);
      const admission = (
        await readRecord(context, "resource-snapshots", admissionId(key))
      )?.value as { state?: string } | undefined;
      // Continue a partial sweep immediately; failed/restricted work keeps backoff.
      await runtime.synchronize(
        resource,
        checkpoint?.coverage === "partial" &&
          admission?.state === "ready" &&
          runtime.refreshState(resource.id) !== "failed",
      );
      return (await readSync(context, key))?.coverage === "partial";
    },
  });
}
