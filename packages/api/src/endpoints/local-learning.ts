import type { LearningLanguage } from "@lumoralingo/language-core";
import type { components } from "../schema";

export type LearningDomain =
  components["schemas"]["LocalLearningSnapshot"]["domain"];
export type ReadingTargetHelpKind = components["schemas"]["TargetHelp"]["kind"];
export interface ReadingTarget {
  learning_language: LearningLanguage;
  id: string;
  source_id: string;
  source_type: string;
  sentence_index: number;
  sentence_text: string;
  kind: "word" | "phrase" | "sentence";
  text: string;
}
export interface ReadingTargetAttempt {
  id: string;
  evidence_count: number;
  strongest_help: "none" | ReadingTargetHelpKind;
}
export interface ReadingTargetPrepared {
  target: ReadingTarget;
  cycle: number;
  eligible: boolean;
  attempt: ReadingTargetAttempt | null;
}
export type LearningEvidencePayload = Omit<
  components["schemas"]["LocalLearningCommand"],
  "operation_id"
>;
export type LearningCommand =
  components["schemas"]["LocalLearningCommand"]["command"];
export type ReadingTargetCommand = Extract<
  LearningCommand,
  { type: `target.${string}` }
>;
/** Local projection, not an invented scheduling result. */
export interface ReadingTargetReviewState extends ReadingTargetPrepared {
  learning_version: LearningVersion;
  completed: boolean;
  failure?: "conflict" | "restricted";
}
export function isReadingTargetId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value)
  );
}
export type LearningSnapshot = components["schemas"]["LocalLearningSnapshot"];
export type LearningReceipt = components["schemas"]["LocalLearningReceipt"];
export interface LearningVersion {
  learning_language: LearningLanguage;
  content_revision: string;
  basis?: string;
}
export interface LocalLearningSaved {
  status: "saved-local";
  operation_id: string;
  /** Committed local disclosure watermark, never a grade or due date. */
  target_attempt?: ReadingTargetAttempt;
  /** Only a server receipt can supply scheduling facts. */
  transition_id?: undefined;
  /** Corrections keep referring to the original answer, not a correction receipt. */
  answer_operation_id?: string;
  signal?: import("./reading-review").ReadingReviewSignal;
  progress?: components["schemas"]["StudyProgressResponse"];
}
export type LearningRead =
  | {
      type: "target.item";
      targetId: string;
      learningLanguage?: LearningLanguage;
      refresh?: boolean;
      localOnly?: boolean;
    }
  | {
      type: "sentence.queue";
      limit: number;
      random: boolean;
      refresh?: boolean;
    }
  | { type: "sentence.stats"; refresh?: boolean }
  | { type: "sentence.context"; itemId: number }
  | { type: "sentence.item"; itemId: number }
  | {
      type: "reading.queue" | "podcast.queue";
      limit: number;
      refresh?: boolean;
    }
  | { type: "podcast.item" | "podcast.signals"; itemId: string | number }
  | {
      type: "study.progress" | "study.highlights";
      sourceId: string;
      learningLanguage?: LearningLanguage;
      total?: number;
    };

/** Bound by the shared durable owner. It never queues a URL or a RequestInit. */
export interface LocalLearningAccess {
  read<T>(request: LearningRead, signal?: AbortSignal): Promise<T>;
  save(
    domain: LearningDomain,
    target: string,
    command: LearningCommand,
    version?: LearningVersion,
  ): Promise<LocalLearningSaved>;
  start<T>(
    domain: "podcast",
    itemId: string | number,
    version?: LearningVersion,
  ): Promise<T>;
  session(
    domain: "podcast",
    reference: string | number,
    command: LearningCommand,
  ): Promise<LocalLearningSaved>;
}
let access: LocalLearningAccess | undefined;
export function getLocalLearningAccess() {
  return access;
}
export function bindLocalLearningAccess(value: LocalLearningAccess) {
  access = value;
  return () => {
    if (access === value) access = undefined;
  };
}
export function learningSessionReference(
  value: string | number,
): string | number {
  return typeof value === "string" && value.startsWith("local:")
    ? value.slice(6)
    : value;
}
export function isLearningSessionId(value: unknown): value is string | number {
  return (
    (typeof value === "number" && Number.isSafeInteger(value) && value > 0) ||
    (typeof value === "string" &&
      /^local:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
        value,
      ))
  );
}
