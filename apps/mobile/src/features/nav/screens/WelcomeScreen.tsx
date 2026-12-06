import { useCacheAdmission } from "@lumoralingo/shared";
import { useIsFocused, useRouter } from "expo-router";
import { ScrollView, StyleSheet } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { getMobileClientCache } from "../../../lib/mobileClientCache";
import { mobileRoutes } from "../../../navigation/routes";
import { useMobileTheme } from "../../../theme/mobileThemeContext";
import { useAiConsent } from "../../ai-consent/useAiConsent";
import { HomeFeatureTour } from "../components/HomeFeatureTour";
import { useHomeSetup } from "../useHomeSetup";

export default function WelcomeScreen() {
  const router = useRouter();
  const focused = useIsFocused();
  const { surfaces } = useMobileTheme();
  const cache = getMobileClientCache();
  const { scope, epoch } = useCacheAdmission(cache);
  const { step, canRestart, restart, save } = useHomeSetup({
    scope,
    isEmpty: false,
  });
  // Read and retain the verified disclosures before the walkthrough reaches Step 3.
  useAiConsent(step === "intro", "onboarding");
  const returnToHome = () => router.dismissTo(mobileRoutes.tabHome() as never);
  const startSetup = () => {
    if (!scope || cache.getAdmission().epoch !== epoch) return;
    // Viewing the welcome screen never rewinds a returning account's guide.
    if (canRestart) restart();
    else if (!step || step === "intro") save("book");
    returnToHome();
  };

  return (
    <SafeAreaView style={[styles.screen, surfaces.pageBackground]}>
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        <HomeFeatureTour
          key={epoch}
          focused={focused}
          onStartSetup={scope ? startSetup : undefined}
          onExit={scope && step !== "intro" ? returnToHome : undefined}
        />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { flexGrow: 1, paddingHorizontal: 20, paddingVertical: 12 },
});
