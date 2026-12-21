import { ActivityIndicator, Text } from "react-native";
import { useRouter } from "expo-router";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  formatAiConsentDisclosure,
  needsAiConsentReview,
  needsAlignmentReview,
  useCacheAdmission,
} from "@lumoralingo/shared";
import { ReadFailureRow } from "../../components/ui/ReadFailureRow";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { mobileRoutes } from "../../navigation/routes";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";
import { AiConsentOptions } from "./AiConsentOptions";
import { useAiConsent } from "./useAiConsent";

export function AiConsentScreen({ back }: { back: () => void }) {
  const consent = useAiConsent();
  const i18n = useI18n();
  const { t } = i18n;
  const style = useThemedStyles(styles);
  const { data, failed, reload, save, pending } = consent;
  const options = (data?.choices ?? []).map((choice) => {
    const prefix = `settings:aiConsent.${choice.feature}` as const;
    return {
      id: choice.feature,
      version: choice.disclosure_version,
      enabled: choice.enabled,
      updatedLabel: needsAiConsentReview(choice)
        ? t("settings:aiConsent.updated")
        : undefined,
      alignmentReview: needsAlignmentReview(choice),
      title: t(`${prefix}.title`),
      summary: t(`${prefix}.summary`),
      disclosure: formatAiConsentDisclosure(choice, i18n),
    };
  });
  return (
    <AiConsentOptions
      options={options}
      pending={pending}
      onChange={(option, enabled) => {
        const choice = data?.choices.find(
          (item) =>
            item.feature === option.id &&
            item.disclosure_version === option.version,
        );
        if (choice) void save(choice, enabled);
      }}
      navigation={{ back }}
      status={
        failed ? (
          <ReadFailureRow
            message={t("settings:aiConsent.loadFailed")}
            onRetry={reload}
            retryAccessibilityLabel={t("common:actions.retry")}
          />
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
  return (
    <AiConsentScreen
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
