import { useI18n } from "@lumoralingo/i18n/react";
import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useAuthStore } from "@lumoralingo/store";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { OwnedTabs } from "./owned-tabs-navigator.android";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  BookOpen,
  ChartNoAxesCombined,
  Headphones,
  House,
  Layers,
} from "lucide-react-native";

import { useMobileContentUploadSnapshot } from "../features/content-upload/MobileContentUploadProvider";
import { startDefaultReviewLanding } from "../features/review/reviewLanding";
import { useMobileTheme } from "../theme/mobileThemeContext";
import { getFloatingTabBarInset } from "./tabBarStyle";
import { reportMobileActionFailure } from "../utils/mobileActionFailure";

function OwnedTabsContent({
  epoch,
  isAdmitted,
}: {
  epoch: string;
  isAdmitted(): boolean;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const uploads = useMobileContentUploadSnapshot();
  const hasEnteredReview = useRef(false);

  return (
    <OwnedTabs
      id="owned-android-tabs"
      backBehavior="history"
      epoch={epoch}
      isAdmitted={isAdmitted}
      screenOptions={{
        headerShown: false,
        lazy: true,
        // The owned host retains mounted page wrappers for native selection;
        // inactive pages are hidden, not detached or frozen.
        freezeOnBlur: false,
        animation: "none",
        sceneStyle: { backgroundColor: colors.surface.canvas },
        // Metadata for JS Tabs' bar-height context, not padding on every scene.
        // Screens retain their existing scroll-tail clearance; do not add it twice.
        tabBarStyle: {
          position: "absolute",
          height: getFloatingTabBarInset(insets.bottom),
        },
      }}
    >
      <OwnedTabs.Screen
        name="nav"
        options={{
          title: t("navigation:tabs.home"),
          tabBarButtonTestID: "mobile-tab-home",
          tabBarIcon: ({ color, size }) => <House color={color} size={size} />,
        }}
      />
      <OwnedTabs.Screen
        name="library"
        options={{
          title: t("navigation:tabs.library"),
          tabBarBadge: uploads.failedCount > 0 ? "!" : undefined,
          tabBarButtonTestID: "mobile-tab-library",
          tabBarIcon: ({ color, size }) => (
            <BookOpen color={color} size={size} />
          ),
        }}
      />
      <OwnedTabs.Screen
        name="podcast"
        options={{
          title: t("navigation:tabs.podcast"),
          tabBarButtonTestID: "mobile-tab-podcast",
          tabBarIcon: ({ color, size }) => (
            <Headphones color={color} size={size} />
          ),
        }}
      />
      <OwnedTabs.Screen
        name="index"
        listeners={({ route, navigation }) => ({
          focus: () => {
            // Only accepted focus can acquire the initial Reading window. A
            // retained pager may be on a different category, so never guess
            // its selection on return or for an explicit route command.
            if (
              hasEnteredReview.current ||
              !isAdmitted() ||
              !navigation.isFocused()
            )
              return;
            hasEnteredReview.current = true;
            if (route.params && Object.keys(route.params).length) return;
            startDefaultReviewLanding();
          },
        })}
        options={{
          title: t("navigation:tabs.review"),
          tabBarButtonTestID: "mobile-tab-review",
          tabBarIcon: ({ color, size }) => <Layers color={color} size={size} />,
        }}
      />
      <OwnedTabs.Screen
        name="stats"
        options={{
          title: t("navigation:tabs.stats"),
          tabBarButtonTestID: "mobile-tab-stats",
          tabBarIcon: ({ color, size }) => (
            <ChartNoAxesCombined color={color} size={size} />
          ),
        }}
      />
    </OwnedTabs>
  );
}

// A cached user is not a current admission proof. Keep protected pages absent,
// but give a failed/unfinished verification a visible, ordinary retry path.
function AdmissionPending() {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const initializing = useAuthStore((state) => state.isLoading);
  const hasUser = useAuthStore((state) => state.user !== null);
  const [retrying, setRetrying] = useState(false);
  const retry = async () => {
    if (retrying || initializing || !hasUser) return;
    setRetrying(true);
    try {
      await useAuthStore.getState().refreshUser();
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "navigation.owned_tabs.admission_retry",
        severity: "warning",
      });
    } finally {
      setRetrying(false);
    }
  };
  return (
    <View
      testID="owned-tabs-admission-pending"
      style={[styles.pending, { backgroundColor: colors.surface.canvas }]}
    >
      <ActivityIndicator color={colors.text.muted} />
      <Text style={{ color: colors.text.muted }}>
        {t("common:status.loadingApp")}
      </Text>
      <Pressable
        testID="owned-tabs-admission-retry"
        accessibilityRole="button"
        disabled={retrying || initializing || !hasUser}
        onPress={() => void retry()}
        style={styles.retry}
      >
        <Text style={{ color: colors.text.primary }}>
          {t("common:actions.retry")}
        </Text>
      </Pressable>
    </View>
  );
}

let nextHost = 0;

/** Observe the actual auth-store admission owner, including transient ABA withdrawals. */
export default function OwnedAndroidTabLayout() {
  const [instance] = useState(() => `owned-${Date.now()}-${++nextHost}`);
  const admission = useMemo(() => {
    let generation = 0;
    let lastScope: string | null | undefined;
    let lastProof: (() => boolean) | null | undefined;
    let lastRetained: boolean | undefined;
    let lastUser: string | null | undefined;
    let snapshot = { generation, admitted: false };
    const read = () => {
      const state = useAuthStore.getState();
      const admitted =
        state.isInitialized &&
        state.user !== null &&
        (state.retainedLocalAccess || state.remoteAdmission?.() === true);
      const user = state.user?.id ?? null;
      if (
        state.sessionScope !== lastScope ||
        state.remoteAdmission !== lastProof ||
        state.retainedLocalAccess !== lastRetained ||
        user !== lastUser ||
        admitted !== snapshot.admitted
      ) {
        lastScope = state.sessionScope;
        lastProof = state.remoteAdmission;
        lastRetained = state.retainedLocalAccess;
        lastUser = user;
        snapshot = { generation: ++generation, admitted };
      }
      return snapshot;
    };
    return {
      read,
      subscribe: (notify: () => void) =>
        useAuthStore.subscribe(() => {
          const previous = snapshot;
          if (read() !== previous) notify();
        }),
    };
  }, []);
  const snapshot = useSyncExternalStore(
    admission.subscribe,
    admission.read,
    admission.read,
  );
  const isAdmitted = useMemo(
    () => () => admission.read() === snapshot && snapshot.admitted,
    [admission, snapshot],
  );
  if (!snapshot.admitted) return <AdmissionPending />;
  const epoch = `${instance}:${snapshot.generation}`;
  return <OwnedTabsContent key={epoch} epoch={epoch} isAdmitted={isAdmitted} />;
}

const styles = StyleSheet.create({
  pending: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12 },
  retry: { minHeight: 44, justifyContent: "center", paddingHorizontal: 20 },
});
