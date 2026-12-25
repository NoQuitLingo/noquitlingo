import { useI18n } from "@noquitlingo/i18n/react";
import { withLayoutContext, useIsFocused } from "expo-router";
import {
  createNavigatorFactory,
  TabActions,
  TabRouter,
  useNavigationBuilder,
  type ParamListBase,
  type TabActionHelpers,
  type TabNavigationState,
  type TabRouterOptions,
  type NavigationAction,
} from "expo-router/react-navigation";
import {
  BottomTabBarHeightContext,
  type BottomTabNavigationOptions,
  type BottomTabNavigationEventMap,
} from "expo-router/js-tabs";
import {
  useDeferredValue,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  OwnedTabsHost,
  type HostHandle,
  type SelectionRequest,
} from "../../modules/noquitlingo-native-tabs/src/owned-tabs-host.android";
import AndroidGlassTabBar from "./AndroidGlassTabBar.android";
import { getFloatingTabBarInset } from "./tabBarStyle";
import { useMobileTheme } from "../theme/mobileThemeContext";
import { reportMobileActionFailure } from "../utils/mobileActionFailure";

type ActionMarker = {
  sequence: number;
  externalSequence: number;
  ownerEpoch: string | null;
};
type State = TabNavigationState<ParamListBase> & {
  __noQuitLingoOwnedTabsAction?: ActionMarker;
};
type Actions = TabActionHelpers<ParamListBase>;
type Options = BottomTabNavigationOptions;
type Events = BottomTabNavigationEventMap;
type BuilderProps = Parameters<
  typeof useNavigationBuilder<State, TabRouterOptions, Actions, Options, Events>
>[1];
type Props = BuilderProps & { epoch: string; isAdmitted(): boolean };
type OwnedAction = NavigationAction & { noQuitLingoOwnedEpoch?: string };
const routeNames = new Set(["nav", "library", "podcast", "index", "stats"]);
const signature = (state: State) =>
  JSON.stringify([
    state.key,
    state.index,
    state.routes.map((route) => [route.key, route.params]),
    state.__noQuitLingoOwnedTabsAction,
  ]);

// Pure decoration of TabRouter results. canGoBack() also calls this reducer;
// its discarded result must never mutate the protocol or schedule a render.
function createOwnedTabRouter(options: TabRouterOptions) {
  const router = TabRouter(options);
  return {
    ...router,
    getStateForAction(...args: Parameters<typeof router.getStateForAction>) {
      const [input, action] = args;
      const result = router.getStateForAction(...args);
      if (result === null) return null;
      const previous = (input as State).__noQuitLingoOwnedTabsAction;
      const ownerEpoch = (action as OwnedAction).noQuitLingoOwnedEpoch ?? null;
      return {
        ...result,
        __noQuitLingoOwnedTabsAction: {
          sequence: (previous?.sequence ?? 0) + 1,
          externalSequence:
            (previous?.externalSequence ?? 0) + (ownerEpoch === null ? 1 : 0),
          ownerEpoch,
        },
      };
    },
  };
}

function OwnedNavigator({ epoch, isAdmitted, ...builderProps }: Props) {
  const insets = useSafeAreaInsets();
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const active = useIsFocused();
  const [, update] = useReducer((value: number) => value + 1, 0);
  const host = useRef<HostHandle>(null);
  const [protocol] = useState(() => ({
    authority: 0,
    ack: 0,
    seen: 0,
    live: false,
    queued: false,
    observed: "",
    observedMarker: undefined as ActionMarker | undefined,
    active,
    // Called only with the actual navigation store, never a potential reducer result.
    observeStore(actual: State) {
      const nextSignature = signature(actual);
      if (nextSignature === this.observed) return;
      const marker = actual.__noQuitLingoOwnedTabsAction;
      const previous = this.observedMarker;
      const onlyOwnedActions =
        marker !== undefined &&
        marker.ownerEpoch === epoch &&
        marker.sequence > (previous?.sequence ?? 0) &&
        marker.externalSequence === (previous?.externalSequence ?? 0);
      if (this.observed && !onlyOwnedActions) {
        this.authority++;
        this.publish();
      }
      this.observed = nextSignature;
      this.observedMarker = marker;
    },
    publish() {
      if (this.queued) return;
      this.queued = true;
      queueMicrotask(() => {
        this.queued = false;
        if (this.live) update();
      });
    },
  }));
  const { state, descriptors, navigation, NavigationContent } =
    useNavigationBuilder<State, TabRouterOptions, Actions, Options, Events>(
      createOwnedTabRouter,
      { ...builderProps, backBehavior: "history" },
    );
  const selectedKey = state.routes[state.index].key;
  // Keep selection urgent, but let a newer selection interrupt cold page construction.
  // The native host shows its existing loading surface until that page commits.
  const deferredSelectedKey = useDeferredValue(selectedKey);
  const [visited, setVisited] = useState(() => new Set([selectedKey]));
  const latest = useRef({ state, navigation, isAdmitted, active });
  useLayoutEffect(() => {
    protocol.live = true;
    return () => {
      protocol.live = false;
    };
  }, [protocol]);
  useLayoutEffect(() => {
    latest.current = { state, navigation, isAdmitted, active };
    // The store may already be ahead of this React commit. Observing it here and
    // at event entry uses the same cursor, so an action is fenced only once.
    protocol.observeStore(navigation.getState() as State);
    if (protocol.active !== active) {
      protocol.authority++;
      protocol.publish();
    }
    protocol.active = active;
    const keys = new Set(state.routes.map((route) => route.key));
    const next = new Set([...visited].filter((key) => keys.has(key)));
    // Retain only pages that actually committed, not an interrupted cold selection.
    if (deferredSelectedKey === selectedKey) next.add(selectedKey);
    if (
      next.size !== visited.size ||
      [...next].some((key) => !visited.has(key))
    )
      setVisited(next);
  }, [
    state,
    navigation,
    isAdmitted,
    active,
    protocol,
    visited,
    selectedKey,
    deferredSelectedKey,
  ]);

  const request = (event: SelectionRequest) => {
    if (
      !protocol.live ||
      event.epoch !== epoch ||
      !Number.isSafeInteger(event.requestId) ||
      event.requestId <= protocol.seen
    )
      return;
    const current = latest.current;
    const before = current.navigation.getState() as State;
    // A real external action may have reached the store before its layout effect.
    // Fence that action before accepting an event from the previous authority.
    protocol.observeStore(before);
    if (event.authorityId !== protocol.authority) return;
    protocol.seen = event.requestId;
    const generation = protocol.authority;
    try {
      const route = before.routes.find((entry) => entry.key === event.key);
      if (
        !route ||
        !routeNames.has(route.name) ||
        !current.active ||
        !current.isAdmitted()
      )
        return;
      const press = current.navigation.emit({
        type: "tabPress",
        target: route.key,
        canPreventDefault: true,
      });
      const afterPress = current.navigation.getState() as State;
      protocol.observeStore(afterPress);
      // A listener may navigate, revoke admission, or synchronously unmount us.
      // Never override that decision with the original tap after it returns.
      if (
        !protocol.live ||
        press.defaultPrevented ||
        protocol.authority !== generation ||
        signature(afterPress) !== signature(before) ||
        !current.isAdmitted()
      )
        return;
      if (before.routes[before.index].key !== route.key) {
        const action: OwnedAction = {
          ...TabActions.jumpTo(route.name, route.params),
          target: before.key,
          noQuitLingoOwnedEpoch: epoch,
        };
        current.navigation.dispatch(action);
      }
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "navigation.owned_tabs.selection",
        severity: "warning",
      });
    } finally {
      // SDK57 dispatch updates its synchronous store before returning. A rejected
      // or no-op action therefore settles to the actual state, never pending forever.
      protocol.observeStore(current.navigation.getState() as State);
      protocol.ack = Math.max(protocol.ack, event.requestId);
      protocol.publish();
    }
  };
  if (
    state.routes.length > 5 ||
    state.routes.some((route) => !routeNames.has(route.name))
  ) {
    throw new Error(
      "Owned tabs only supports the five configured visible tabs",
    );
  }
  const loadingNativeID = `owned-tabs-loading:${encodeURIComponent(epoch)}`;
  const pages = state.routes.map((route) => ({
    key: route.key,
    nativeID: `owned-tabs:${encodeURIComponent(epoch)}:${encodeURIComponent(route.key)}`,
  }));
  return (
    <NavigationContent>
      <BottomTabBarHeightContext.Provider
        value={getFloatingTabBarInset(insets.bottom)}
      >
        <OwnedTabsHost
          key={epoch}
          hostRef={host}
          style={[styles.host, { backgroundColor: colors.surface.canvas }]}
          frame={{
            epoch,
            authorityId: protocol.authority,
            ackRequestId: protocol.ack,
            selectedKey,
            active: active && isAdmitted(),
            loadingNativeID,
            traceEnabled: __DEV__,
            pages,
          }}
          onRequest={request}
        >
          <View
            collapsable={false}
            nativeID={loadingNativeID}
            testID="owned-tabs-loading"
            style={[StyleSheet.absoluteFill, styles.loading]}
            accessibilityRole="progressbar"
            accessibilityLabel={t("common:status.loading")}
          >
            <ActivityIndicator color={colors.text.muted} />
            <Text style={{ color: colors.text.muted }}>
              {t("common:status.loading")}
            </Text>
          </View>
          {state.routes
            .filter(
              (route) =>
                visited.has(route.key) ||
                (route.key === selectedKey &&
                  route.key === deferredSelectedKey),
            )
            .map((route) => (
              <View
                key={route.key}
                collapsable={false}
                style={StyleSheet.absoluteFill}
                nativeID={
                  pages.find((page) => page.key === route.key)!.nativeID
                }
              >
                {descriptors[route.key].render()}
              </View>
            ))}
          <AndroidGlassTabBar
            state={state}
            descriptors={descriptors}
            navigation={navigation}
            insets={insets}
            onOwnedAccessibilitySelect={(key) => {
              void host.current
                ?.selectFromAccessibility(epoch, protocol.authority, key)
                .catch((error: unknown) =>
                  reportMobileActionFailure(error, {
                    operation: "navigation.owned_tabs.accessibility",
                    severity: "warning",
                  }),
                );
            }}
          />
        </OwnedTabsHost>
      </BottomTabBarHeightContext.Provider>
    </NavigationContent>
  );
}
const Navigator = createNavigatorFactory(OwnedNavigator)()
  .Navigator as typeof OwnedNavigator;
export const OwnedTabs = withLayoutContext<
  Options,
  typeof Navigator,
  State,
  Events
>(Navigator, undefined, true);
const styles = StyleSheet.create({
  host: { flex: 1 },
  loading: {
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
  },
});
