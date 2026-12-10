import { useEffect, useLayoutEffect, useRef } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import { useLocation } from "react-router-dom";
import { useDesktopSessionRecovery } from "../../hooks/useDesktopSessionRecovery";
import { useToast } from "../ui/Toast";

export function DesktopSessionRecoveryNotice() {
  const { t } = useI18n();
  const { addToast, dismissToast } = useToast();
  const { pathname } = useLocation();
  const { available, episode, openRecovery } = useDesktopSessionRecovery();
  const notice = useRef<{ episode: number; id: number } | null>(null);
  const openFromCurrentRoute = useRef(openRecovery);
  const onAccountForm = /^\/(login|register)\/?$/.test(pathname);

  useLayoutEffect(() => {
    openFromCurrentRoute.current = openRecovery;
  }, [openRecovery]);

  useEffect(() => {
    if (
      notice.current &&
      (!available || onAccountForm || notice.current.episode !== episode)
    ) {
      dismissToast(notice.current.id);
    }
    if (
      !available ||
      episode === null ||
      onAccountForm ||
      notice.current?.episode === episode
    )
      return;
    notice.current = {
      episode,
      id: addToast(t("auth:session.expired"), "info", 8000, {
        label: t("auth:session.signInAgain"),
        onClick: () => openFromCurrentRoute.current(),
        autoDismiss: true,
      }),
    };
  }, [addToast, available, dismissToast, episode, onAccountForm, t]);

  return null;
}
