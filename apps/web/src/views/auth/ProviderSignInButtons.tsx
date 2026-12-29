import type { Ref } from "react";
import { Mail } from "lucide-react";
import type { SocialProvider } from "@noquitlingo/api";
import { useI18n } from "@noquitlingo/i18n/react";
import google from "../../../../../packages/ui-tokens/assets/provider-sign-in/google.png";
import appleLight from "../../../../../packages/ui-tokens/assets/provider-sign-in/apple-on-white.png";
import appleDark from "../../../../../packages/ui-tokens/assets/provider-sign-in/apple-white-transparent.png";
import {
  appleOnBlackColors,
  appleOnWhiteColors,
  providerBrandColors,
} from "../../../../../packages/ui-tokens/assets/provider-sign-in/brandColors";
import { useWebTheme } from "../../theme/webThemeContext";
import { SignupLegalNotice } from "./SignupLegalNotice";
import "./providerSignIn.css";

export type ProviderSignIn = {
  providers: SocialProvider[];
  mayCreateAccount: boolean;
  pending: boolean;
  onPress: (provider: SocialProvider) => void;
  onCancel?: () => void;
};

export function SignInMethods({
  provider,
  disabled,
  onEmail,
  emailRef,
  signup = false,
}: {
  provider?: ProviderSignIn;
  disabled: boolean;
  onEmail?: () => void;
  emailRef?: Ref<HTMLButtonElement>;
  signup?: boolean;
}) {
  const { t } = useI18n();
  const { colorScheme } = useWebTheme();
  const light = colorScheme === "light";
  const appleColors = light ? appleOnWhiteColors : appleOnBlackColors;
  const notice = provider?.mayCreateAccount ? <SignupLegalNotice /> : null;

  return (
    <div className="grid min-w-0 gap-4">
      {!signup && notice}
      <div className="sign-in-methods" aria-busy={provider?.pending}>
        {provider?.providers.includes("google") ? (
          <button
            type="button"
            onClick={() => provider.onPress("google")}
            disabled={disabled}
            className="sign-in-action sign-in-method provider-google"
            style={{ color: providerBrandColors.google[colorScheme].text }}
          >
            <img src={google} alt="" width={20} height={20} />
            <span>
              {t(
                provider.mayCreateAccount
                  ? "auth:social.google"
                  : "auth:social.googleSignIn",
              )}
            </span>
          </button>
        ) : null}
        {provider?.providers.includes("apple") ? (
          <button
            type="button"
            onClick={() => provider.onPress("apple")}
            disabled={disabled}
            className="sign-in-action sign-in-method"
            style={{
              color: appleColors.text,
              borderWidth: light ? 0.5 : undefined,
              backgroundColor: light ? appleColors.background : undefined,
            }}
          >
            <img
              src={light ? appleLight : appleDark}
              alt=""
              width={44}
              height={44}
            />
            <span>
              {t(
                provider.mayCreateAccount
                  ? "auth:social.apple"
                  : "auth:social.appleSignIn",
              )}
            </span>
          </button>
        ) : null}
        {onEmail ? (
          <button
            type="button"
            ref={emailRef}
            className="sign-in-action sign-in-method"
            onClick={onEmail}
            disabled={disabled}
          >
            <Mail aria-hidden="true" size={21} />
            <span>
              {t(
                signup
                  ? "auth:login.actions.continueEmail"
                  : "auth:login.actions.signInEmail",
              )}
            </span>
          </button>
        ) : null}
      </div>
      {signup && notice}
      {provider?.onCancel ? (
        <button
          type="button"
          className="min-h-11 justify-self-center rounded-lg px-3 text-sm text-text-secondary hover:text-text-primary"
          onClick={provider.onCancel}
        >
          {t("common:actions.cancel")}
        </button>
      ) : null}
    </div>
  );
}
