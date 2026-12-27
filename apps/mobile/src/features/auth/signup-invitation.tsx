import { useFocusEffect, useNavigation } from "expo-router";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import type { Dispatch, ReactNode, RefObject, SetStateAction } from "react";
import { Keyboard } from "react-native";
import { message } from "@noquitlingo/i18n";
import { useSettingsStore } from "@noquitlingo/store";

import { promptNativeSecret } from "../../components/ui/nativeDialog";
import { resolveSignInServer } from "./signInServer";

type SignupInvitation = { origin: string; addAccount: boolean; code: string };

type InvitationState = {
  draft: SignupInvitation | null;
  setDraft: Dispatch<SetStateAction<SignupInvitation | null>>;
  promptedServers: RefObject<Set<string>>;
};

// An unvalidated code shared by the auth screens, never route params or storage.
const SignupInvitationDraft = createContext<InvitationState | null>(null);

export function SignupInvitationDraftProvider({
  children,
}: {
  children: ReactNode;
}) {
  const [draft, setDraft] = useState<SignupInvitation | null>(null);
  // Cancelling a direct registration link must not prompt again on sign-in.
  const promptedServers = useRef(new Set<string>());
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
    <SignupInvitationDraft.Provider
      value={{ draft, setDraft, promptedServers }}
    >
      {children}
    </SignupInvitationDraft.Provider>
  );
}

export function useSignupInvitationDraft(origin: string, addAccount: boolean) {
  const { draft, setDraft } = useContext(SignupInvitationDraft) ?? {};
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
  const promptedServers = useContext(SignupInvitationDraft)?.promptedServers;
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
    async ({
      oncePerServer,
      onCancel,
    }: { oncePerServer?: boolean; onCancel?: () => void } = {}) => {
      if (!origin || !navigation.isFocused() || pending.current) return null;
      if (oncePerServer && promptedServers?.current.has(origin)) return null;
      const controller = new AbortController();
      pending.current = controller;
      Keyboard.dismiss();
      try {
        const draft = await promptNativeSecret({
          title: message("auth:register.title"),
          inputLabel: message("auth:register.invitationLabel"),
          confirmLabel: message("common:actions.continue"),
          cancelLabel: message("auth:register.actions.signIn"),
          maxLength: 64,
          signal: controller.signal,
        });
        if (controller.signal.aborted || !navigation.isFocused()) return null;
        promptedServers?.current.add(origin);
        const code = draft?.trim();
        if (!code) onCancel?.();
        return code || null;
      } finally {
        if (pending.current === controller) pending.current = null;
      }
    },
    [navigation, origin, promptedServers],
  );
}
