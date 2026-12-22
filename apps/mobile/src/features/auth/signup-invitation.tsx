import { useFocusEffect, useNavigation } from "expo-router";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { Keyboard } from "react-native";
import { message } from "@noquitlingo/i18n";
import { useSettingsStore } from "@noquitlingo/store";

import { promptNativeSecret } from "../../components/ui/nativeDialog";
import { resolveSignInServer } from "./signInServer";

type SignupInvitation = { origin: string; addAccount: boolean; code: string };

type InvitationState = [
  SignupInvitation | null,
  Dispatch<SetStateAction<SignupInvitation | null>>,
];

// An unvalidated code shared by the auth screens, never route params or storage.
const SignupInvitationDraft = createContext<InvitationState | null>(null);

export function SignupInvitationDraftProvider({
  children,
}: {
  children: ReactNode;
}) {
  const state = useState<SignupInvitation | null>(null);
  const [, setDraft] = state;
  const origin = useSettingsStore((settings) => {
    const server = resolveSignInServer(
      settings.backendOverrideEnabled,
      settings.backendBaseUrl,
    );
    return server.ok ? server.origin : "";
  });
  useEffect(() => {
    setDraft((draft) => (draft?.origin === origin ? draft : null));
  }, [origin, setDraft]);

  return (
    <SignupInvitationDraft.Provider value={state}>
      {children}
    </SignupInvitationDraft.Provider>
  );
}

export function useSignupInvitationDraft(origin: string, addAccount: boolean) {
  const [draft, setDraft] = useContext(SignupInvitationDraft) ?? [];
  const code =
    draft?.origin === origin && draft.addAccount === addAccount
      ? draft.code
      : undefined;
  const setCode = useCallback(
    (next?: string) => {
      if (!origin) return;
      setDraft?.((current) => {
        if (next) return { origin, addAccount, code: next };
        return current?.origin === origin && current.addAccount === addAccount
          ? null
          : current;
      });
    },
    [addAccount, origin, setDraft],
  );
  return [code, setCode] as const;
}

export function useSignupInvitationPrompt(origin: string) {
  const navigation = useNavigation();
  const pending = useRef<AbortController | null>(null);
  useFocusEffect(
    useCallback(() => {
      if (!origin) return;
      return () => {
        pending.current?.abort();
        pending.current = null;
      };
    }, [origin]),
  );

  return useCallback(
    async ({ cancelToSignIn = false } = {}) => {
      if (!origin || !navigation.isFocused() || pending.current) return null;
      const controller = new AbortController();
      pending.current = controller;
      Keyboard.dismiss();
      try {
        const draft = await promptNativeSecret({
          title: message("auth:register.title"),
          inputLabel: message("auth:register.invitationLabel"),
          confirmLabel: message("common:actions.continue"),
          cancelLabel: cancelToSignIn
            ? message("auth:register.actions.signIn")
            : undefined,
          maxLength: 64,
          signal: controller.signal,
        });
        return !controller.signal.aborted && navigation.isFocused()
          ? draft?.trim() || null
          : null;
      } finally {
        if (pending.current === controller) pending.current = null;
      }
    },
    [navigation, origin],
  );
}
