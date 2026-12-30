import type { ReactNode } from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import brandMark from "../../../../../assets/brand/noquitlingo-app-icon-dark.svg";
import { AuthTopBar } from "../../components/layout/AuthTopBar";
import { getDesktopWindowControls } from "../../components/layout/desktopTitlebar";

export function AuthEntryFrame({ children }: { children: ReactNode }) {
  const hasTitlebar = Boolean(getDesktopWindowControls());
  return (
    <main
      className={`auth-entry custom-scrollbar relative flex h-dvh items-start justify-center overflow-y-auto overscroll-contain bg-surface-canvas px-6 pb-[max(2rem,env(safe-area-inset-bottom))] font-sans text-text-primary sm:[scrollbar-gutter:stable_both-edges] ${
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
  stacked = false,
  children,
}: {
  invitation?: boolean;
  title: string;
  showBrand?: boolean;
  stacked?: boolean;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <header
      className={
        stacked
          ? "flex flex-col items-center gap-[7px] pb-5 text-center"
          : "space-y-1.5 text-center"
      }
    >
      {showBrand && !invitation && !getDesktopWindowControls() ? (
        <div
          className={`flex items-center justify-center text-lg font-bold tracking-tight ${stacked ? "flex-col gap-3 leading-6" : "mb-5 gap-2"}`}
          dir="ltr"
        >
          <img
            src={brandMark}
            alt=""
            width={stacked ? 64 : 36}
            height={stacked ? 64 : 36}
            className={stacked ? "rounded-[15px]" : "rounded-lg"}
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
