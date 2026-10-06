import {
  ApiError,
  authService,
  contentNotesApi,
  type ContentNote,
  type ContentNoteCreate,
  type LocalNoteCommand,
} from "@lumoralingo/api";
import {
  LocalDataError,
  type LocalReadContext,
  type LocalResource,
} from "../contracts";
import { projectedRecord, readRecord, readLocalWindow } from "../records";
import { getLocalDataRuntime, type LocalDataRuntime } from "../runtime";
import { defineFeatureData } from "../registry";
import { newReadingProgressWriteId } from "../../utils/readingProgressOutbox";

export const notesData = defineFeatureData({
  id: "content-notes",
  preparation: {
    mode: "coordinated",
    owner: "registerNotes",
    detail:
      "Walk account-owned notes and tombstones in bounded UUID pages, fenced against pending edits and replay.",
  },
  resources: [
    {
      id: "notes",
      policy: "synced-records",
      owner: "content-notes",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
  ],
  commands: [{ id: "notes.edit", mode: "local", owner: "content-notes" }],
});
/** Pending anchors are captured inputs, never a fabricated canonical locator. */
export interface SavedNote {
  id: string;
  source_type: "epub" | "plain_text";
  source_id: string;
  body: string;
  version: number;
  server?: ContentNote;
  anchor?: ContentNoteCreate["anchor"];
  deleted: boolean;
  status: "saved" | "pending" | "conflict" | "restricted";
}
const parent = (type: string, id: string) => JSON.stringify([type, id]);
const editsId = "notes:edits";
const editMarker = (id: string) => ({
  id: editsId,
  recipe: 1,
  cursor: null,
  snapshot: id,
  coverage: "complete" as const,
  synchronizedAt: Date.now(),
});
function noteRecord(note: SavedNote) {
  return projectedRecord("notes", note.id, note, {
    parent: parent(note.source_type, note.source_id),
    search: note.body.slice(0, 16_000),
    order: note.id,
  });
}
function projectNote(input: ContentNote): SavedNote {
  if (
    !input ||
    !/^[a-f0-9-]{36}$/i.test(input.id) ||
    !["epub", "plain_text"].includes(input.source_type) ||
    typeof input.source_id !== "string" ||
    typeof input.body !== "string" ||
    !Number.isSafeInteger(input.version) ||
    input.version < 1 ||
    !input.locator ||
    !["chapter", "sentence", "text_range"].includes(input.locator.kind)
  )
    throw new LocalDataError("invalid-data");
  const server: ContentNote = {
    id: input.id,
    user_id: input.user_id,
    source_type: input.source_type,
    source_id: input.source_id,
    item_id: input.item_id,
    body: input.body,
    quote: input.quote,
    locator: input.locator,
    version: input.version,
    created_at: input.created_at,
    updated_at: input.updated_at,
  };
  return {
    id: server.id,
    source_type: server.source_type,
    source_id: server.source_id,
    body: server.body,
    version: server.version,
    server,
    deleted: false,
    status: "saved",
  };
}
export function notesLocalResource(
  sourceType: "epub" | "plain_text",
  sourceId: string,
  limit = 200,
): LocalResource<SavedNote[]> {
  const id = `notes:${parent(sourceType, sourceId)}`;
  return {
    id,
    queryKey: `${id}:${limit}`,
    feature: "content-notes",
    collections: ["notes"],
    async read(context) {
      const checkpoint = await context.checkpoint(id);
      const allSynced =
        (await context.checkpoint("notes:sync"))?.coverage === "complete";
      const resolved =
        (checkpoint?.cursor as { resolvedSource?: string } | undefined)
          ?.resolvedSource ?? sourceId;
      const rows = await readLocalWindow(
        context,
        { collection: "notes", parent: parent(sourceType, resolved) },
        limit,
      );
      return {
        data:
          rows.records.length || checkpoint || allSynced
            ? rows.records
                .map((row) => row.value as unknown as SavedNote)
                .filter((note) => !note.deleted || note.status === "conflict")
            : undefined,
        complete:
          (allSynced || checkpoint?.coverage === "complete") && !rows.hasMore,
      };
    },
    async synchronize(context) {
      const marker = await context.checkpoint(id);
      const offset =
        marker?.coverage === "partial"
          ? Number((marker.cursor as { offset: number }).offset)
          : 0;
      const fence = {
        id: editsId,
        snapshot: (await context.checkpoint(editsId))?.snapshot ?? null,
      };
      const response = await contentNotesApi.list(
        sourceType,
        sourceId,
        offset,
        { signal: context.signal },
      );
      if (
        response.offset !== offset ||
        response.scope !== "unit" ||
        response.items.length > 100 ||
        !Number.isSafeInteger(response.total)
      )
        throw new LocalDataError("invalid-data");
      const notes = response.items.map(projectNote),
        next = offset + notes.length;
      await context.commit({
        origin: "remote",
        ifCheckpoint: fence,
        upserts: notes.map(noteRecord),
        checkpoint: {
          id,
          recipe: 1,
          cursor: { offset: next, resolvedSource: response.resolved_source_id },
          coverage:
            next < response.total && notes.length ? "partial" : "complete",
          snapshot: null,
          synchronizedAt: Date.now(),
        },
      });
      // Offset absence never deletes text. Individual authoritative tombstones or
      // a local delete own removal; reindex can relocate the canonical source.
    },
  };
}
function body(value: string) {
  const normalized = value.trim();
  if (!normalized || [...normalized].length > 20_000)
    throw new LocalDataError("invalid-data");
  return normalized;
}
const flights = new WeakMap<LocalDataRuntime, Map<string, Promise<unknown>>>();
export function editLocalNote(
  command: LocalNoteCommand,
  runtime = getLocalDataRuntime(),
): Promise<SavedNote> {
  if (!runtime)
    return Promise.reject(new LocalDataError("storage-unavailable"));
  const id = command.action === "create" ? command.value.id : command.note_id;
  if (!id || !/^[a-f0-9-]{36}$/i.test(id))
    return Promise.reject(new LocalDataError("invalid-data"));
  const guard = authService.captureLocalAdmissionGuard(),
    epoch = runtime.getAdmission()?.epoch;
  const map = flights.get(runtime) ?? new Map<string, Promise<unknown>>();
  flights.set(runtime, map);
  const input = JSON.parse(JSON.stringify(command)) as LocalNoteCommand;
  const work = (map.get(id) ?? Promise.resolve())
    .catch(() => undefined)
    .then(async () => {
      const context = await runtime.context();
      if (!guard() || epoch !== runtime.getAdmission()?.epoch)
        throw new LocalDataError("retired");
      const fence = {
        id: editsId,
        snapshot: (await context.checkpoint(editsId))?.snapshot ?? null,
      };
      const existing = (await readRecord(context, "notes", id))
        ?.value as unknown as SavedNote | undefined;
      let note: SavedNote;
      if (input.action === "create") {
        if (existing) throw new LocalDataError("conflict");
        input.value.body = body(input.value.body);
        note = {
          id,
          source_type: input.value.source_type,
          source_id: input.value.source_id,
          body: input.value.body,
          anchor: input.value.anchor,
          version: 1,
          deleted: false,
          status: "pending",
        };
      } else {
        const expected =
          input.action === "update"
            ? input.value.expected_version
            : input.expected_version;
        if (
          !existing ||
          existing.deleted ||
          existing.version !== expected ||
          ["conflict", "restricted"].includes(existing.status)
        )
          throw new LocalDataError("conflict");
        if (input.action === "update") {
          input.value.body = body(input.value.body);
          if (existing.body === input.value.body) return existing;
        }
        note = {
          ...existing,
          body: input.action === "update" ? input.value.body : existing.body,
          version: expected + 1,
          deleted: input.action === "delete",
          status: "pending",
        };
      }
      const operationId = newReadingProgressWriteId(),
        row = noteRecord(note);
      await context.commit({
        origin: "local",
        ifCheckpoint: fence,
        checkpoint: editMarker(operationId),
        upserts: [row],
        operation: {
          id: operationId,
          command: "notes.edit",
          collection: "notes",
          entityId: id,
          payload: projectedRecord("notes", id, { command: input, note }).value,
          basis: existing ? String(existing.version) : null,
        },
      });
      void runtime.flush().catch(() => undefined);
      return note;
    })
    .finally(() => {
      if (map.get(id) === work) map.delete(id);
    });
  map.set(id, work);
  return work;
}
export function registerNotes(runtime: LocalDataRuntime) {
  runtime.registerCommand({
    id: "notes.edit",
    async execute(operation, context) {
      const { command, note } = operation.payload as unknown as {
        command: LocalNoteCommand;
        note: SavedNote;
      };
      try {
        const result = await contentNotesApi.replay(operation.id, command, {
          signal: context.signal,
        });
        if (
          result.operation_id !== operation.id ||
          (result.note?.id ?? result.tombstone?.id) !== note.id
        )
          throw new LocalDataError("invalid-data");
        return {
          status: "acknowledged",
          checkpoint: editMarker(`${operation.id}:ack`),
          records: [
            noteRecord(
              result.note
                ? projectNote(result.note)
                : {
                    ...note,
                    status: "saved",
                    deleted: true,
                    version: result.tombstone!.version,
                  },
            ),
          ],
        };
      } catch (error) {
        if (
          error instanceof ApiError &&
          [403, 404, 409, 410, 422].includes(error.status)
        ) {
          const status = [403, 404, 410].includes(error.status)
            ? "restricted"
            : "conflict";
          const fence = {
            id: editsId,
            snapshot: (await context.checkpoint(editsId))?.snapshot ?? null,
          };
          const latest = (await readRecord(context, "notes", note.id))
            ?.value as unknown as SavedNote | undefined;
          if (latest)
            await context.commit({
              origin: "local",
              ifCheckpoint: fence,
              checkpoint: editMarker(`${operation.id}:${status}`),
              upserts: [noteRecord({ ...latest, status })],
            });
          return { status };
        }
        throw error;
      }
    },
  });
  return runtime.registerRecipe({
    id: "notes:sync",
    feature: "content-notes",
    kind: "metadata",
    async run(context: LocalReadContext) {
      const marker = await context.checkpoint("notes:sync");
      const after =
        marker?.coverage === "partial"
          ? (marker.cursor as { after: string }).after
          : undefined;
      const fence = {
        id: editsId,
        snapshot: (await context.checkpoint(editsId))?.snapshot ?? null,
      };
      const response = await contentNotesApi.sync(after, {
        signal: context.signal,
      });
      if (
        response.items.length > 100 ||
        (response.next_id && response.next_id <= (after ?? ""))
      )
        throw new LocalDataError("invalid-data");
      const rows = [];
      for (const item of response.items) {
        if (item.note) rows.push(noteRecord(projectNote(item.note)));
        else {
          if (
            !item.deleted_at ||
            !Number.isSafeInteger(item.version) ||
            item.version < 1
          )
            throw new LocalDataError("invalid-data");
          const previous = (await readRecord(context, "notes", item.id))
            ?.value as unknown as SavedNote | undefined;
          rows.push(
            noteRecord({
              ...previous,
              id: item.id,
              source_type: item.source_type,
              source_id: item.source_id,
              body: previous?.body ?? "",
              version: item.version,
              deleted: true,
              status: "saved",
            }),
          );
        }
      }
      await context.commit({
        origin: "remote",
        ifCheckpoint: fence,
        upserts: rows,
        checkpoint: {
          id: "notes:sync",
          recipe: 1,
          cursor: { after: response.next_id },
          coverage: response.next_id ? "partial" : "complete",
          snapshot: null,
          synchronizedAt: Date.now(),
        },
      });
      return Boolean(response.next_id);
    },
  });
}
