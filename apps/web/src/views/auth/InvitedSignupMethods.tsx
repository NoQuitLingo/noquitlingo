import { useEffect, useRef, useState } from "react";
import {
  AuthRuntimeChangedError,
  SIGNUP_TERMS_VERSION,
  type SocialProvider,
} from "@noquitlingo/api";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  signupInviteErrorKey,
  socialSignInErrorKey,
} from "@noquitlingo/shared";
import { readAccountRegistry } from "../../auth/accountProfiles";
import { useToast } from "../../components/ui/Toast";
import { AuthEntryFrame, AuthEntryHeading } from "./AuthEntry";
import {
  forgetBrowserProviderSignIn,
  startBrowserProviderSignIn,
} from "./browserProviderSignIn";
import { SignInMethods } from "./ProviderSignInButtons";
import { resolveSignupBackendOrigin } from "./signInServer";

export function InvitedSignupMethods({
  origin,
  providers,
  invitation,
  addAccount,
  returnTo,
  onEmail,
  onSignIn,
  onRejected,
}: {
  origin: string;
  providers: SocialProvider[];
  invitation: { code: string; current: () => boolean };
  addAccount: boolean;
  returnTo: string;
  onEmail?: () => void;
  onSignIn: () => void;
  onRejected: () => void;
}) {
  const { t } = useI18n();
  const { addToast } = useToast();
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    const restore = (event: PageTransitionEvent) => {
      if (!event.persisted || !request.current) return;
      request.current.abort();
      request.current = null;
      forgetBrowserProviderSignIn();
      setPending(false);
    };
    window.addEventListener("pageshow", restore);
    return () => {
      request.current?.abort();
      window.removeEventListener("pageshow", restore);
    };
  }, []);

  const start = async (provider: SocialProvider) => {
    if (request.current) return;
    const previousAccount = readAccountRegistry().activeAccountId;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    try {
      await startBrowserProviderSignIn(
        provider,
        {
          kind: "login",
          previousAccount,
          returnTo,
          addAccount,
          termsVersion: SIGNUP_TERMS_VERSION,
          allowInvitationContinuation: true,
        },
        () =>
          invitation.current() &&
          resolveSignupBackendOrigin() === origin &&
          readAccountRegistry().activeAccountId === previousAccount,
        controller.signal,
        invitation.code,
      );
    } catch (failure) {
      if (controller.signal.aborted) return;
      request.current = null;
      setPending(false);
      if (signupInviteErrorKey(failure)) onRejected();
      else if (failure instanceof AuthRuntimeChangedError) onSignIn();
      else addToast(t(socialSignInErrorKey(failure)), "warning");
    }
  };

  return (
    <AuthEntryFrame>
      <section className="grid gap-6">
        <AuthEntryHeading title={t("auth:login.actions.createAccount")} />
        <SignInMethods
          signup
          disabled={pending}
          onEmail={onEmail}
          provider={{
            providers,
            mayCreateAccount: true,
            pending,
            onPress: (provider) => void start(provider),
          }}
        />
        <button
          type="button"
          disabled={pending}
          onClick={onSignIn}
          className="min-h-12 justify-self-center rounded-lg px-3 text-sm text-text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg"
        >
          {t("auth:login.actions.alreadyMember")}{" "}
          <span className="font-bold text-text-link">
            {t("auth:login.actions.signIn")}
          </span>
        </button>
      </section>
    </AuthEntryFrame>
  );
}
