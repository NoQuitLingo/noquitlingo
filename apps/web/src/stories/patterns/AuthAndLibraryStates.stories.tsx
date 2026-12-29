import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState, type ComponentProps } from "react";
import {
  BookOpen,
  CheckCircle2,
  Headphones,
  Loader2,
  Lock,
  Mail,
  User,
  WifiOff,
} from "lucide-react";

import { Button, Input } from "../../components/ui";
import {
  LoginSurface,
  type LoginSurfaceState,
} from "../../views/auth/LoginSurface";
import { RegistrationClosedPanel } from "../../views/auth/RegistrationClosedPanel";
import {
  CoverCard,
  titleGlyph,
  withTone,
} from "../../views/navDashboard/coverCard";
import { StoryGrid, StorySection } from "../storybook-layout";

const meta = {
  title: "Patterns/Web/Auth And Libraries",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;
type CoverCardStoryItem = ComponentProps<typeof CoverCard>["item"];

const noop = () => {};

const audiobookItems: CoverCardStoryItem[] = [
  {
    id: "secret-garden",
    title: "The Secret Garden",
    subtitle: "Frances Hodgson Burnett",
    type: "Audiobook",
    sourceType: "audiobook",
    coverGlyph: "SG",
    coverTone: withTone(1),
    modeBadge: "Subtitles",
    chapterBadge: "1 track",
    progress: 42,
  },
  {
    id: "field-notes",
    title: "English Listening Field Notes With A Long Title",
    subtitle: "NoQuitLingo Studio",
    type: "Audiobook",
    sourceType: "audiobook",
    coverGlyph: "EF",
    coverTone: withTone(2),
    modeBadge: "12 tracks",
    progress: 7,
  },
  {
    id: "no-transcript",
    title: "Evening Short Stories",
    subtitle: "Audio only",
    type: "Audiobook",
    sourceType: "audiobook",
    coverGlyph: "ES",
    coverTone: withTone(3),
    chapterBadge: "No transcript",
  },
];

const comicItems: CoverCardStoryItem[] = [
  {
    id: "quiet-city",
    title: "Quiet City Frames",
    subtitle: "Page 18 of 64",
    type: "Comic",
    sourceType: "comic",
    coverGlyph: titleGlyph("Quiet City Frames"),
    coverTone: withTone(0),
    modeBadge: "Continue",
    progress: 28,
  },
  {
    id: "new-archive",
    title: "Moonlit Grammar Notes",
    subtitle: "CBZ comic",
    type: "Comic",
    sourceType: "comic",
    coverGlyph: titleGlyph("Moonlit Grammar Notes"),
    coverTone: withTone(4),
    modeBadge: "New",
  },
  {
    id: "broken-rar",
    title: "Damaged Archive With Metadata Problem",
    subtitle: "Unsupported archive header",
    type: "Comic",
    sourceType: "comic",
    coverGlyph: titleGlyph("Damaged Archive"),
    coverTone: withTone(2),
    isProblem: true,
    problemLabel: "Unreadable",
  },
];

const storySavedAccounts = [
  {
    id: "account-1",
    email: "maya@example.com",
    backendBaseUrl: "https://api.noquitlingo.example",
  },
  {
    id: "account-2",
    email: "reader@example.com",
    backendBaseUrl: "https://learning.example.com",
  },
];

const baseLoginState: LoginSurfaceState = {
  activeSavedAccountId: "account-1",
  advancedOpen: false,
  backendBaseUrl: "",
  backendOverrideEnabled: false,
  connectionError: null,
  defaultServerHost: null,
  emailSelected: false,
  email: "maya@example.com",
  error: null,
  loading: false,
  mode: "normal",
  password: "correct horse battery staple",
  registrationAllowed: true,
  requiresInvite: false,
  reviewOptionsForError: false,
  savedAccounts: storySavedAccounts,
  savedAccountError: null,
  switchingAccountId: null,
};

function LoginFixture({
  advancedOpen = false,
  mode = "normal",
  withError = false,
}: {
  advancedOpen?: boolean;
  mode?: LoginSurfaceState["mode"];
  withError?: boolean;
}) {
  const [state, setState] = useState<LoginSurfaceState>(() => ({
    ...baseLoginState,
    advancedOpen,
    emailSelected: withError,
    error: withError
      ? "Unable to sign in. Check your connection and try again."
      : null,
    mode,
    reviewOptionsForError: withError,
  }));

  return (
    <div className="flex min-h-[640px] items-center justify-center rounded-2xl border border-border bg-surface-canvas p-6">
      <LoginSurface
        state={state}
        actions={{
          selectEmail: () =>
            setState((current) => ({ ...current, emailSelected: true })),
          backToMethods: () =>
            setState((current) => ({
              ...current,
              emailSelected: false,
              password: "",
              error: null,
            })),
          changeEmail: (email) =>
            setState((current) => ({ ...current, email, error: null })),
          changePassword: (password) =>
            setState((current) => ({ ...current, password, error: null })),
          closeAdvanced: () =>
            setState((current) => ({ ...current, advancedOpen: false })),
          openAccountManager: noop,
          openAdvanced: () =>
            setState((current) => ({ ...current, advancedOpen: true })),
          openRegistration: noop,
          saveServerSettings: (settings) =>
            setState((current) => ({
              ...current,
              ...settings,
              advancedOpen: false,
              connectionError: null,
            })),
          submit: noop,
          useSavedAccount: (switchingAccountId) =>
            setState((current) => ({ ...current, switchingAccountId })),
        }}
      />
    </div>
  );
}

function RegistrationCard({ state }: { state: "loading" | "closed" }) {
  const isClosed = state === "closed";

  return (
    <div className="relative min-h-[520px] overflow-hidden rounded-2xl border border-border bg-surface-canvas p-5">
      <div className="relative mx-auto flex min-h-[480px] max-w-md items-center">
        {isClosed ? (
          <RegistrationClosedPanel onBackToLogin={noop} />
        ) : (
          <div className="w-full rounded-2xl border border-border bg-surface-card p-6 shadow-xl">
            <div className="mb-6 text-center">
              <h3 className="text-2xl font-bold tracking-tight text-text-primary">
                Join NoQuitLingo
              </h3>
              <p className="mt-2 text-sm text-text-muted">
                Create an account with password feedback.
              </p>
            </div>
            <div className="space-y-4">
              <Input icon={User} value="Maya" readOnly aria-label="Username" />
              <Input
                icon={Mail}
                value="maya@example.com"
                readOnly
                aria-label="Email"
              />
              <Input
                icon={Lock}
                type="password"
                value="correct horse battery staple"
                readOnly
                aria-label="Password"
              />
              <Input
                icon={Lock}
                type="password"
                value="correct horse battery staple"
                readOnly
                aria-label="Confirm password"
              />
              <div className="grid grid-cols-4 gap-1">
                {[0, 1, 2, 3].map((item) => (
                  <div
                    key={item}
                    className="h-1.5 rounded-full bg-action-primary-bg"
                  />
                ))}
              </div>
              <Button fullWidth isLoading={state === "loading"} onClick={noop}>
                Create Account
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function LibraryGrid({ items }: { items: CoverCardStoryItem[] }) {
  return (
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          onClick={noop}
          className="group text-start"
        >
          <CoverCard item={item} />
          <p className="mt-3 line-clamp-2 text-sm font-bold text-text-primary">
            {item.title}
          </p>
          <p className="mt-1 text-xs text-text-muted">{item.subtitle}</p>
        </button>
      ))}
    </div>
  );
}

export const AuthEntryStates: Story = {
  render: () => (
    <StoryGrid>
      <StorySection title="Login default">
        <LoginFixture />
      </StorySection>
      <StorySection title="Login error">
        <LoginFixture withError />
      </StorySection>
      <StorySection title="Login add-account">
        <LoginFixture mode="add-account" />
      </StorySection>
      <StorySection title="Register loading">
        <RegistrationCard state="loading" />
      </StorySection>
      <StorySection title="Registration closed">
        <RegistrationCard state="closed" />
      </StorySection>
    </StoryGrid>
  ),
};

export const LoginOptionsState: Story = {
  render: () => <LoginFixture advancedOpen />,
};

export const LibraryCollectionStates: Story = {
  render: () => (
    <div className="space-y-6">
      <StorySection
        title="Audiobook library cards"
        description="Transcript, multitrack, audio-only, progress, and long-title cover states using shared Web cover cards."
      >
        <LibraryGrid items={audiobookItems} />
      </StorySection>
      <StorySection
        title="Visual reading library cards"
        description="Continue, new, and unreadable archive states for the local comic library."
      >
        <LibraryGrid items={comicItems} />
      </StorySection>
      <StorySection title="Library status surfaces">
        <div className="grid gap-4 md:grid-cols-3">
          <div className="rounded-2xl border border-border bg-surface-card p-5 text-sm text-text-muted">
            <Loader2 className="mb-3 h-5 w-5 animate-spin text-action-primary-bg" />
            Loading local library...
          </div>
          <div className="rounded-2xl border border-border bg-surface-card p-5 text-sm text-text-muted">
            <WifiOff className="mb-3 h-5 w-5 text-status-warning-fg" />
            Catalog unavailable. Retry from the library header.
          </div>
          <div className="rounded-2xl border border-border bg-surface-card p-5 text-sm text-text-muted">
            <BookOpen className="mb-3 h-5 w-5 text-action-primary-bg" />
            Empty library. Add audiobooks or comics and refresh.
          </div>
        </div>
      </StorySection>
    </div>
  ),
};

export const PodcastListShellStates: Story = {
  render: () => (
    <StoryGrid>
      <StorySection title="Podcast library import summary">
        <div className="rounded-2xl border border-border bg-surface-card p-5">
          <div className="mb-4 flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-bold text-text-primary">
                Podcast subscriptions
              </p>
              <p className="text-xs text-text-muted">
                Subscription list import completed with some items needing
                attention.
              </p>
            </div>
            <Button
              size="sm"
              variant="secondary"
              icon={Headphones}
              onClick={noop}
            >
              Import list
            </Button>
          </div>
          <div className="space-y-2 rounded-xl border border-status-warning-fg/25 bg-status-warning-fg/10 p-3 text-xs text-text-secondary">
            <p>
              <strong className="text-text-primary">18 imported</strong> · 3
              skipped · 2 failed
            </p>
            <p>Unavailable podcast · Access required</p>
          </div>
        </div>
      </StorySection>
      <StorySection title="Playlist rows">
        <div className="space-y-3 rounded-2xl border border-border bg-surface-card p-5">
          {[
            "Daily Shadowing",
            "Review Later",
            "A very long playlist name that should truncate cleanly",
          ].map((name, index) => (
            <div
              key={name}
              className="flex items-center gap-3 rounded-xl border border-border bg-surface-raised p-3"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-action-primary-bg/10 text-action-primary-bg">
                {index === 0 ? (
                  <CheckCircle2 className="h-5 w-5" />
                ) : (
                  <Headphones className="h-5 w-5" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-text-primary">
                  {name}
                </p>
                <p className="text-xs text-text-muted">
                  {index === 1 ? 0 : index + 4} episodes
                </p>
              </div>
              <Button size="icon" variant="ghost" onClick={noop}>
                <Headphones className="h-4 w-4" />
              </Button>
            </div>
          ))}
        </div>
      </StorySection>
    </StoryGrid>
  ),
};
