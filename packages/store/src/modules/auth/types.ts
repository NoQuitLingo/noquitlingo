/**
 * Auth Store Types
 */

import type { ProviderSession, SocialProvider } from "@lumoralingo/api";

export interface User {
  id: string;
  email: string;
  username: string | null;
  avatar_url: string | null;
  role: "user" | "admin";
  is_active: boolean;
  is_verified?: boolean;
  email_verification_required?: boolean;
  passwordless_provider?: SocialProvider | null;
  created_at: string;
}

export interface AuthState {
  // State
  user: User | null;
  sessionScope: string | null;
  displayUntil: number | null;
  /** Local identity permits retained data; it never supplies network authority. */
  retainedLocalAccess: boolean;
  /** Current verified-response proof for optional remote consumers, never persisted. */
  remoteAdmission: (() => boolean) | null;
  isLoading: boolean;
  isInitialized: boolean;
  error: string | null;

  // Actions
  login: (email: string, password: string) => Promise<void>;
  loginWithProvider: (
    session: ProviderSession,
    expectedScope?: string,
  ) => Promise<void>;
  reauthenticate: (password: string, expectedScope: string) => Promise<void>;
  logout: () => Promise<void>;
  register: (
    email: string,
    password: string,
    username?: string,
    turnstileToken?: string | null,
  ) => Promise<void>;
  changePassword: (current: string, next: string) => Promise<void>;
  refreshUser: () => Promise<void>;

  clearError: () => void;

  // Internal
  _initialize: () => Promise<void>;
  _bindSession: (scope: string | null) => void;
  _clearSession: () => void;
}
