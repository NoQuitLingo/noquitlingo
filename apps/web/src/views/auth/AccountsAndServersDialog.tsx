import { useId, useState, type FormEvent } from "react";
import { Check, Cloud, Loader2, Server } from "lucide-react";
import {
  getServerHostLabel,
  validateBackendOriginInput,
} from "@noquitlingo/shared";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  authInputClass,
  authSubmitClass,
} from "../../components/layout/authFormStyles";
import { Dialog } from "../../components/ui/Dialog";
import {
  ForwardArrowIcon,
  ForwardChevronIcon,
} from "../../components/ui/DirectionalIcons";
import type { LoginSurfaceProps } from "./LoginSurface";

function SavedAccounts({ state, actions }: LoginSurfaceProps) {
  const { t } = useI18n();
  const titleId = useId();
  return (
    <section className="space-y-3" aria-labelledby={titleId}>
      <h3
        id={titleId}
        className="font-sans text-[15px] font-bold text-text-primary"
      >
        {t("auth:account.sections.savedAccounts")}
      </h3>
      <div className="overflow-hidden rounded-[17px] border border-border bg-surface-card">
        {state.savedAccounts.map((account) => {
          const isActive = account.id === state.activeSavedAccountId;
          const isSwitching = state.switchingAccountId === account.id;
          const isDisabled = Boolean(state.switchingAccountId) || state.loading;
          const accountHost = getServerHostLabel(
            account.backendBaseUrl,
            t("auth:login.options.savedServer"),
          );
          const accountAction = isSwitching
            ? t("auth:login.options.switchingTo")
            : isActive
              ? t("auth:login.options.continue")
              : t("auth:login.options.use");
          const accountStatus = isSwitching
            ? t("auth:login.options.switching")
            : isActive
              ? t("auth:login.options.currentAccount")
              : t("auth:login.options.savedAccount");

          return (
            <button
              type="button"
              key={account.id}
              aria-label={t("auth:login.options.savedAccountAccessibility", {
                action: accountAction,
                email: account.email,
                server: accountHost,
                status: accountStatus,
              })}
              aria-busy={isSwitching}
              disabled={isDisabled}
              onClick={() => actions.useSavedAccount(account.id)}
              className="flex min-h-[74px] w-full items-center gap-3 border-b border-border-subtle px-4 py-3 text-start last:border-b-0 hover:bg-surface-subtle focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-action-primary-bg disabled:cursor-not-allowed disabled:opacity-60"
            >
              <span className="min-w-0 flex-1">
                <span
                  dir="ltr"
                  className="block truncate text-sm font-bold leading-[18px] text-text-primary"
                >
                  {account.email}
                </span>
                <span className="mt-1 flex min-w-0 items-center gap-2">
                  <span
                    dir="ltr"
                    className="truncate text-xs leading-[18px] text-text-muted"
                  >
                    {accountHost}
                  </span>
                  {isActive ? (
                    <span className="shrink-0 rounded-full bg-action-primary-bg/10 px-2 py-0.5 text-xs font-bold leading-4 text-text-secondary">
                      {t("auth:login.options.current")}
                    </span>
                  ) : null}
                </span>
              </span>
              {isSwitching ? (
                <Loader2
                  aria-hidden="true"
                  className="h-[18px] w-[18px] shrink-0 motion-safe:animate-spin text-text-secondary"
                />
              ) : (
                <ForwardArrowIcon
                  aria-hidden="true"
                  className="h-[18px] w-[18px] shrink-0 text-text-muted"
                />
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
}

// Mount only while open. Closing the sheet discards its draft without changing
// the active server, account, or provider discovery.
export function AccountsAndServersDialog({
  actions,
  state,
}: LoginSurfaceProps) {
  const { t } = useI18n();
  const id = useId();
  const hasAccounts = state.savedAccounts.length > 0;
  const [draftBackendBaseUrl, setDraftBackendBaseUrl] = useState(
    state.backendBaseUrl,
  );
  const [draftBackendOverrideEnabled, setDraftBackendOverrideEnabled] =
    useState(state.backendOverrideEnabled);
  const [serverUrlTouched, setServerUrlTouched] = useState(false);

  const serverSettingsChanged =
    draftBackendOverrideEnabled !== state.backendOverrideEnabled ||
    (draftBackendOverrideEnabled &&
      draftBackendBaseUrl.trim() !== state.backendBaseUrl.trim());
  const backendOriginResult = validateBackendOriginInput(draftBackendBaseUrl);
  const validationError =
    draftBackendOverrideEnabled && "reason" in backendOriginResult
      ? t(
          backendOriginResult.reason === "empty"
            ? "auth:login.errors.serverAddressMissing"
            : "auth:login.errors.serverAddressInvalid",
        )
      : null;
  const draftError = serverUrlTouched ? validationError : null;
  const visibleConnectionError =
    draftError ?? (!serverSettingsChanged ? state.connectionError : null);
  const canSaveServer =
    !state.switchingAccountId &&
    !state.loading &&
    serverSettingsChanged &&
    (!draftBackendOverrideEnabled || backendOriginResult.ok);

  const handleSaveServer = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setServerUrlTouched(true);
    if (!canSaveServer) return;

    actions.saveServerSettings({
      backendOverrideEnabled: draftBackendOverrideEnabled,
      backendBaseUrl:
        draftBackendOverrideEnabled && backendOriginResult.ok
          ? backendOriginResult.origin
          : state.backendBaseUrl,
    });
  };

  return (
    <Dialog
      isOpen
      onClose={actions.closeAdvanced}
      title={t("auth:login.options.accountsAndServers")}
      presentation="responsive-sheet"
      maxWidth="max-w-lg"
    >
      <div className="space-y-6">
        {state.savedAccountError ? (
          <p role="alert" className="text-sm text-status-error-fg">
            {state.savedAccountError}
          </p>
        ) : null}
        {hasAccounts ? <SavedAccounts state={state} actions={actions} /> : null}
        <form className="space-y-3" onSubmit={handleSaveServer} noValidate>
          <fieldset className="min-w-0">
            <legend
              className={
                hasAccounts
                  ? "mb-3 font-sans text-[15px] font-bold text-text-primary"
                  : "sr-only"
              }
            >
              {t("settings:server.sectionTitle")}
            </legend>
            <div className="overflow-hidden rounded-[17px] border border-border bg-surface-card">
              {[false, true].map((custom) => {
                const selected = custom === draftBackendOverrideEnabled;
                const Icon = custom ? Server : Cloud;
                return (
                  <label
                    key={String(custom)}
                    className="relative block border-b border-border-subtle last:border-b-0"
                  >
                    <input
                      className="peer absolute inset-0 h-full w-full cursor-pointer opacity-0"
                      type="radio"
                      tabIndex={selected ? 0 : -1}
                      name={id}
                      value={custom ? "custom" : "default"}
                      checked={selected}
                      onChange={() => {
                        setDraftBackendOverrideEnabled(custom);
                        setServerUrlTouched(false);
                      }}
                    />
                    <span className="flex min-h-14 cursor-pointer items-center gap-3 px-4 py-3 peer-hover:bg-surface-subtle peer-focus-visible:ring-2 peer-focus-visible:ring-inset peer-focus-visible:ring-action-primary-bg">
                      <Icon aria-hidden="true" size={20} className="shrink-0" />
                      <span
                        dir={custom ? undefined : "ltr"}
                        className="min-w-0 flex-1 break-words text-base font-medium text-text-primary"
                      >
                        {custom
                          ? t("auth:login.options.selfHosted")
                          : (state.defaultServerHost ??
                            t("auth:login.actions.cloud"))}
                      </span>
                      {selected ? (
                        <Check
                          aria-hidden="true"
                          className="size-5 shrink-0 text-text-primary"
                        />
                      ) : custom ? (
                        <ForwardChevronIcon
                          aria-hidden="true"
                          className="size-[18px] shrink-0"
                        />
                      ) : null}
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>

          {draftBackendOverrideEnabled ? (
            <div className="space-y-2 pt-1">
              <label
                htmlFor={id}
                className="block text-sm font-semibold text-text-primary"
              >
                {t("auth:login.options.serverAddress")}
              </label>
              <input
                id={id}
                dir="ltr"
                aria-invalid={Boolean(draftError)}
                aria-describedby={draftError ? `${id}-error` : `${id}-help`}
                autoCapitalize="none"
                autoComplete="off"
                autoCorrect="off"
                inputMode="url"
                type="url"
                value={draftBackendBaseUrl}
                onChange={(event) => {
                  setDraftBackendBaseUrl(event.target.value);
                  setServerUrlTouched(false);
                }}
                onBlur={() => setServerUrlTouched(true)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") setServerUrlTouched(true);
                }}
                placeholder={t("auth:login.options.serverPlaceholder")}
                className={authInputClass + " scroll-mb-28"}
              />
              {!draftError ? (
                <p
                  id={`${id}-help`}
                  className="text-xs leading-[18px] text-text-secondary"
                >
                  {t("auth:login.options.serverHelp")}
                </p>
              ) : null}
            </div>
          ) : null}

          {visibleConnectionError ? (
            <p
              id={`${id}-error`}
              role="alert"
              className="text-sm text-status-error-fg"
            >
              {visibleConnectionError}
            </p>
          ) : null}

          {serverSettingsChanged ? (
            <button
              type="submit"
              disabled={!canSaveServer}
              className={authSubmitClass}
            >
              {t("auth:login.options.saveServer")}
            </button>
          ) : null}
        </form>
      </div>
    </Dialog>
  );
}
