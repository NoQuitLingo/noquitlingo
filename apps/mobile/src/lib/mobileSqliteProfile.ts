import type {
  CachePersistenceObservation,
  CacheSqlValue,
} from "@lumoralingo/shared/client-cache";

export type NativeSqliteWork = "open" | "run" | "all" | "transaction" | "close";
export type NativeSqliteProfile = {
  work: NativeSqliteWork;
  queueMs: number;
  executionMs: number;
  statements: number;
  statementAwaitMs: number;
  activeStatement: string;
  activeStatementMs: number;
  slowestStatement: string;
  slowestStatementMs: number;
  maxBindings: number;
  maxResultRows: number;
  resultChars: number;
};
export type MobileSqliteObservation = CachePersistenceObservation & {
  profile?: NativeSqliteProfile;
  blocker?: { operation: number; profile: NativeSqliteProfile };
};

/** Tags come only from this fixed vocabulary, never SQL or parameter text. */
function statementTag(sql: string, values: readonly CacheSqlValue[]) {
  const text = sql.trimStart();
  if (/^BEGIN\b/i.test(text)) return "begin";
  if (/^COMMIT\b/i.test(text)) return "commit";
  if (/^ROLLBACK\b/i.test(text)) return "rollback";
  if (/^PRAGMA\b/i.test(text)) return "pragma";
  if (/^(CREATE|ALTER|DROP)\b/i.test(text)) return "schema";
  let kind = "other";
  if (/local_records\b/i.test(text))
    kind = /^SELECT\b/i.test(text) ? "records-read" : "records-write";
  else if (/local_operations\b/i.test(text))
    kind = /^SELECT\b/i.test(text) ? "outbox-read" : "outbox-write";
  else if (/local_checkpoints\b/i.test(text)) kind = "checkpoint";
  else if (/local_scopes\b/i.test(text)) kind = "scope";
  // Collection is binding 2 in the record query/upsert and protection queries.
  // Do not interpret arbitrary IDs, scope strings, or JSON payloads as labels.
  const collection = /\bcollection\b/i.test(text) ? values[1] : undefined;
  const domain =
    typeof collection === "string"
      ? ([
          "library",
          "wordbook",
          "vocabulary",
          "reading",
          "podcast",
          "review",
          "navigation",
          "statistics",
          "voice",
          "audiobook",
          "comic",
          "activity",
          "generated",
          "resource",
        ].find(
          (prefix) =>
            collection === prefix || collection.startsWith(`${prefix}-`),
        ) ?? "other")
      : "other";
  return `${kind}.${domain}`;
}

/** Preview-only counters. Await time includes JS delivery, not just SQL CPU.
 * This owns no timers, promises, scheduling, SQL, or retained row/value arrays. */
export function createNativeSqliteTrace(
  operation: number,
  work: NativeSqliteWork,
) {
  const queuedAt = Date.now();
  let startedAt: number | undefined;
  let active: { tag: string; began: number } | undefined;
  let statements = 0,
    statementAwaitMs = 0,
    slowestStatementMs = 0;
  let slowestStatement = "none",
    maxBindings = 0,
    maxResultRows = 0,
    resultChars = 0;
  return {
    operation,
    start() {
      startedAt = Date.now();
    },
    statement(sql: string, values: readonly CacheSqlValue[]) {
      const statement = { tag: statementTag(sql, values), began: Date.now() };
      active = statement;
      statements++;
      maxBindings = Math.max(maxBindings, values.length);
      return (rows?: unknown) => {
        const elapsed = Math.max(0, Date.now() - statement.began);
        statementAwaitMs += elapsed;
        if (slowestStatement === "none" || elapsed > slowestStatementMs) {
          slowestStatement = statement.tag;
          slowestStatementMs = elapsed;
        }
        if (active === statement) active = undefined;
        if (Array.isArray(rows)) {
          maxResultRows = Math.max(maxResultRows, rows.length);
          // Count characters only; never copy, decode, or retain payload text.
          for (const row of rows)
            if (typeof row?.payload === "string")
              resultChars += row.payload.length;
        }
      };
    },
    snapshot(): NativeSqliteProfile {
      const now = Date.now();
      const activeStatementMs = active ? Math.max(0, now - active.began) : 0;
      return {
        work,
        queueMs: Math.max(0, (startedAt ?? now) - queuedAt),
        executionMs: startedAt === undefined ? 0 : Math.max(0, now - startedAt),
        statements,
        statementAwaitMs: statementAwaitMs + activeStatementMs,
        activeStatement:
          active?.tag ??
          (startedAt === undefined ? "queued" : "between-statements"),
        activeStatementMs,
        slowestStatement,
        slowestStatementMs,
        maxBindings,
        maxResultRows,
        resultChars,
      };
    },
  };
}
