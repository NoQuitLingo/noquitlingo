import type { components } from "../schema";

export type LearningDomain = "study" | "sentence" | "reading" | "podcast";
export type LearningCommand =
  components["schemas"]["LocalLearningCommand"]["command"];
export type LearningSnapshot = components["schemas"]["LocalLearningSnapshot"];
export type LearningReceipt = components["schemas"]["LocalLearningReceipt"];
export interface LearningVersion {
  content_revision: string;
  basis?: string;
}
export interface LocalLearningSaved {
  status: "saved-local";
  operation_id: string;
  /** Only a server receipt can supply scheduling facts. */
  transition_id?: undefined;
  /** Corrections keep referring to the original answer, not a correction receipt. */
  answer_operation_id?: string;
  signal?: import("./reading-review").ReadingReviewSignal;
  progress?: components["schemas"]["StudyProgressResponse"];
}
export type LearningRead =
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
    domain: "reading" | "podcast",
    itemId: string | number,
    version?: LearningVersion,
  ): Promise<T>;
  session(
    domain: "reading" | "podcast",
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
