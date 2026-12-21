import type { LearningLanguage } from "@lumoralingo/language-core";

export type PracticeFeedbackMode = "target" | "explanation" | "bilingual";
export type PracticeDifficultyPreference = "auto" | "easy" | "core" | "stretch";

export interface PracticeSettings {
  user_id: string;
  feedback_mode: PracticeFeedbackMode;
  difficulty_preference: PracticeDifficultyPreference;
  reflection_prompt_enabled: boolean;
  skeleton_hints_enabled: boolean;
}

export interface PracticeRecommendation {
  goal: string;
  why_this_task: string;
  starter_prompt: string;
  expected_user_action: string;
  difficulty: string;
  feedback_style: string;
  next_step_policy: string;
}

export interface PracticeStep {
  id: number;
  step_order: number;
  step_type: string;
  prompt?: string | null;
  user_input?: string | null;
  ai_response: Record<string, unknown>;
  feedback_mode?: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface PracticeSession {
  learning_language: LearningLanguage;
  id: number;
  day_id: number;
  origin: string;
  status: "active" | "completed" | "abandoned";
  source_session_id?: number | null;
  title?: string | null;
  ai_recommended_goal?: string | null;
  difficulty?: string | null;
  context_snapshot: Record<string, unknown>;
  summary?: string | null;
  suggested_review_points: Array<Record<string, unknown>>;
  user_feedback: Record<string, unknown>;
  started_at: string;
  completed_at?: string | null;
  steps: PracticeStep[];
}

export interface PracticeDay {
  learning_language: LearningLanguage;
  id: number;
  local_date: string;
  timezone: string;
  status: string;
  daily_summary?: string | null;
  daily_memory_summary?: string | null;
  session_count: number;
  total_minutes: number;
  sessions: PracticeSession[];
}

export interface PracticeTodayResponse {
  day: PracticeDay;
  settings: PracticeSettings;
  active_session?: PracticeSession | null;
}

export interface PracticeRecommendRequest {
  learning_language: LearningLanguage;
  quick_action?: string;
  check_in?: string;
  timezone?: string;
  source_session_id?: number;
}

export interface PracticeRecommendResponse {
  day: PracticeDay;
  session: PracticeSession;
  recommendation: PracticeRecommendation;
}

export interface PracticeDaysResponse {
  items: PracticeDay[];
  total: number;
  limit: number;
  offset: number;
}

export interface PracticeAIFeedback {
  positive_note: string;
  one_priority_fix: string;
  natural_version: string;
  revision_prompt: string;
  optional_deep_dive?: string | null;
  suggested_memory_candidates: Array<Record<string, unknown>>;
}

export interface PracticeContextSection {
  title: string;
  items: string[];
}

export interface PracticeContextRead {
  session_id: number;
  summary: string;
  sections: PracticeContextSection[];
}

export interface PracticeTurnRequest {
  message: string;
  client_intent?: string;
}

export interface PracticeTurnDecision {
  assistant_message: string;
  next_action: string;
  context_used: string[];
  loop_state: Record<string, unknown>;
  suggested_memory_candidates: Array<Record<string, unknown>>;
  session_summary?: string | null;
}

export interface PracticeTurnResponse {
  session: PracticeSession;
  assistant_step: PracticeStep;
  context: PracticeContextRead;
  turn: PracticeTurnDecision;
}

export interface PracticeStepCreatePayload {
  step_type: string;
  prompt?: string;
  user_input?: string;
  ai_response?: Record<string, unknown>;
  feedback_mode?: string;
  metadata?: Record<string, unknown>;
}

export interface PracticeUserFeedbackPayload {
  labels?: string[];
  note?: string;
}

export type PracticeSettingsUpdate = Partial<
  Pick<
    PracticeSettings,
    | "feedback_mode"
    | "difficulty_preference"
    | "reflection_prompt_enabled"
    | "skeleton_hints_enabled"
  >
>;
