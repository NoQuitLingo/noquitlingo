import {
  AuthRuntimeChangedError,
  finishDesktopSocialLogin,
  runWithRequestDeadline,
  startSocialLogin,
  type SocialProvider,
} from "@noquitlingo/api";
import { getDesktopLocalAuthRuntime } from "../../utils/desktopLocalAuthRuntime";
import { createProviderAttemptProof } from "./browserProviderSignIn";

const HANDOFF_DEADLINE_MS = 10 * 60 * 1000;
const POLL_INTERVAL_MS = 2000;

function waitForProvider(signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, POLL_INTERVAL_MS);
    if (signal.aborted) finish();
    else signal.addEventListener("abort", finish, { once: true });
  });
}

export async function signInWithDesktopProvider({
  provider,
  origin,
  expectedUserId,
  isCurrent,
  signal,
}: {
  provider: SocialProvider;
  origin: string;
  expectedUserId?: number;
  isCurrent: () => boolean;
  signal: AbortSignal;
}) {
  return runWithRequestDeadline(
    async (ownedSignal) => {
      const assertCurrent = () => {
        if (
          ownedSignal.aborted ||
          getDesktopLocalAuthRuntime() !== undefined ||
          !isCurrent()
        )
          throw new AuthRuntimeChangedError();
      };
      const { verifier, challenge } = await createProviderAttemptProof();
      assertCurrent();
      const started = await startSocialLogin(
        origin,
        { channel: "desktop", challenge, provider },
        ownedSignal,
      );
      assertCurrent();
      if (
        !("url" in started && started.url) ||
        !(await window.noQuitLingoDesktop?.openExternal?.(started.url))
      ) {
        throw new Error("Desktop provider browser unavailable.");
      }
      // The OS prompt is optional. Only a finish response can complete this attempt.
      for (;;) {
        await waitForProvider(ownedSignal);
        assertCurrent();
        const session = await finishDesktopSocialLogin(
          origin,
          {
            attempt_id: started.attemptId,
            verifier,
            expected_user_id: expectedUserId,
          },
          ownedSignal,
        );
        assertCurrent();
        if (session) return session;
      }
    },
    HANDOFF_DEADLINE_MS,
    signal,
  );
}
