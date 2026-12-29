import type { ReactNode } from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import brandMark from "../../../../../assets/brand/noquitlingo-app-icon-dark.svg";
import { AuthTopBar } from "../../components/layout/AuthTopBar";
import { getDesktopWindowControls } from "../../components/layout/desktopTitlebar";

export function AuthEntryFrame({ children }: { children: ReactNode }) {
  const hasTitlebar = Boolean(getDesktopWindowControls());
  return (
    <main
      className={`custom-scrollbar relative flex h-dvh items-start justify-center overflow-y-auto overscroll-contain bg-surface-canvas px-6 pb-[max(2rem,env(safe-area-inset-bottom))] font-sans text-text-primary sm:[scrollbar-gutter:stable_both-edges] ${
        hasTitlebar ? "pt-20" : "pt-[max(2rem,env(safe-area-inset-top))]"
      }`}
    >
      <AuthTopBar />
      <div className="my-auto w-full min-w-0 max-w-[400px] shrink-0">
        {children}
      </div>
    </main>
  );
}

export function AuthEntryHeading({
  title,
  invitation = false,
  showBrand = true,
  children,
}: {
  invitation?: boolean;
  title: string;
  showBrand?: boolean;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <header className="space-y-1.5 text-center">
      {showBrand && !invitation && !getDesktopWindowControls() ? (
        <div
          className="mb-5 flex items-center justify-center gap-2 text-lg font-bold tracking-tight"
          dir="ltr"
        >
          <img
            src={brandMark}
            alt=""
            width={36}
            height={36}
            className="rounded-lg"
          />
          {t("common:appName")}
        </div>
      ) : null}
      <h1
        className={`break-words font-serif font-bold tracking-tight text-text-primary [&:lang(zh)]:font-sans ${
          invitation
            ? "text-[28px] leading-[37px]"
            : "text-[31px] leading-[42px]"
        }`}
      >
        {title}
      </h1>
      {children}
    </header>
  );
}
