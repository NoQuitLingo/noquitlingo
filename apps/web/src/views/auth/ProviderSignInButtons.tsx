import type { CSSProperties } from "react";
import type { SocialProvider } from "@noquitlingo/api";
import { useI18n } from "@noquitlingo/i18n/react";
import google from "../../../../../packages/ui-tokens/assets/provider-sign-in/google.png";
import appleOnBlack from "../../../../../packages/ui-tokens/assets/provider-sign-in/apple-on-black.png";
import appleOnWhite from "../../../../../packages/ui-tokens/assets/provider-sign-in/apple-on-white.png";
import { providerBrandColors } from "../../../../../packages/ui-tokens/assets/provider-sign-in/brandColors";
import "./providerSignIn.css";

function colorVariables(provider: SocialProvider): CSSProperties {
  return Object.fromEntries(
    Object.entries(providerBrandColors[provider]).flatMap(([theme, colors]) =>
      Object.entries(colors).map(([role, value]) => [
        `--sign-in-${theme}-${role}`,
        value,
      ]),
    ),
  );
}

const googleColors = colorVariables("google");
const appleColors = colorVariables("apple");

export function ProviderSignInButtons({
  providers,
  disabled,
  pending,
  onPress,
}: {
  providers: SocialProvider[];
  disabled: boolean;
  pending: boolean;
  onPress: (provider: SocialProvider) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="grid gap-2.5" aria-busy={pending}>
      {providers.includes("google") && (
        <button
          type="button"
          onClick={() => onPress("google")}
          disabled={disabled}
          className="provider-button provider-google"
          style={googleColors}
        >
          <img src={google} alt="" width={20} height={20} />
          {t("auth:social.google")}
        </button>
      )}
      {providers.includes("apple") && (
        <button
          type="button"
          onClick={() => onPress("apple")}
          disabled={disabled}
          className="provider-button provider-apple"
          style={appleColors}
        >
          <img
            src={appleOnBlack}
            className="apple-mark-light"
            alt=""
            width={52}
            height={52}
          />
          <img
            src={appleOnWhite}
            className="apple-mark-dark"
            alt=""
            width={52}
            height={52}
          />
          {t("auth:social.apple")}
        </button>
      )}
      <div className="flex items-center gap-3 py-1 text-xs text-text-muted">
        <span className="h-px flex-1 bg-border-default" />
        {t("auth:social.or")}
        <span className="h-px flex-1 bg-border-default" />
      </div>
    </div>
  );
}
