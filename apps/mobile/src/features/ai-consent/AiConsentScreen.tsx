import { ActivityIndicator, Text } from "react-native";
import { useRouter } from "expo-router";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  formatAiConsentDisclosure,
  useCacheAdmission,
} from "@lumoralingo/shared";
import { ReadFailureRow } from "../../components/ui/ReadFailureRow";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { mobileRoutes } from "../../navigation/routes";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";
import { AiConsentOptions } from "./AiConsentOptions";
import { useAiConsent } from "./useAiConsent";

type Props = { consent: ReturnType<typeof useAiConsent> } & (
  | {
      finish: () => void;
      embedded?: boolean;
      onPreviewChange?: (open: boolean) => void;
    }
  | { back: () => void }
);

export function AiConsentScreen({ consent, ...navigation }: Props) {
  const i18n = useI18n();
  const { t } = i18n;
  const style = useThemedStyles(styles);
  const { data, failed, reload, save, pending, madeChoice } = consent;
  const options = (data?.choices ?? []).map((choice) => {
    const prefix = `settings:aiConsent.${choice.feature}` as const;
    return {
      id: choice.feature,
      version: choice.disclosure_version,
      enabled: choice.enabled,
      title: t(`${prefix}.title`),
      summary: t(`${prefix}.summary`),
      disclosure: formatAiConsentDisclosure(choice, i18n),
    };
  });
  return (
    <AiConsentOptions
      options={options}
      pending={pending}
      onChange={(option, enabled) => void save(option, enabled)}
      navigation={
        "finish" in navigation
          ? {
              ...navigation,
              madeChoice,
              // Don't offer a choice until this server's disclosure has been seen.
              previewOnly: !data,
            }
          : navigation
      }
      status={
        failed ? (
          "back" in navigation && (
            <ReadFailureRow
              message={t("settings:aiConsent.loadFailed")}
              onRetry={reload}
              retryAccessibilityLabel={t("common:actions.retry")}
            />
          )
        ) : data ? (
          <Text style={style.status}>
            {t("settings:aiConsent.unavailable")}
          </Text>
        ) : (
          <ActivityIndicator
            style={style.status}
            accessibilityLabel={t("common:status.loading")}
          />
        )
      }
    />
  );
}

export default function AiConsentSettingsScreen() {
  const { epoch } = useCacheAdmission(getMobileClientCache());
  return <ScopedAiConsentSettings key={epoch} />;
}

function ScopedAiConsentSettings() {
  const router = useRouter();
  const consent = useAiConsent();
  return (
    <AiConsentScreen
      consent={consent}
      back={() =>
        router.canGoBack()
          ? router.back()
          : router.replace(mobileRoutes.tabSettings() as never)
      }
    />
  );
}

const styles = createThemedStyles(({ colors }) => ({
  status: {
    marginTop: 16,
    color: colors.text.secondary,
    fontSize: 15,
    lineHeight: 22,
  },
}));
