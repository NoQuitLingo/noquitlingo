/** AuthService owns the only durable, backend/account-scoped session projection. */
import { create } from "zustand";
import {
  authService,
  AuthRuntimeChangedError,
  AuthSessionExpiredError,
  CACHED_SESSION_LEASE_MS,
  type VerifiedUserAdmission,
} from "@noquitlingo/api";
import { adoptProfileCapabilities } from "@noquitlingo/shared/client-policy";
import { zustandStorage } from "../../lib/storage";
import type { AuthState, User } from "./types";

let generation = 0;
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
let refreshFlight: Promise<void> | undefined;
let refreshFlightCurrent: (() => boolean) | undefined;

function cancelSessionWork() {
  generation++;
  clearTimeout(expiryTimer);
  expiryTimer = undefined;
  refreshFlight = undefined;
  refreshFlightCurrent = undefined;
}

export const useAuthStore = create<AuthState>()((set, get) => {
  let publishedRuntimeCurrent: () => boolean = () => false;
  let authenticationEpoch: number | null = null;
  const hasCurrentAdmission = () => {
    const state = get();
    return (
      publishedRuntimeCurrent() &&
      state.sessionScope === authService.getSessionScope() &&
      state.user !== null &&
      (state.retainedLocalAccess || state.remoteAdmission?.() === true)
    );
  };
  const current = (epoch: number, scope: string | null) =>
    generation === epoch &&
    get().sessionScope === scope &&
    authService.getSessionScope() === scope;

  const acceptsAdmission = (
    epoch: number,
    scope: string | null,
    admission: VerifiedUserAdmission,
  ) =>
    admission.isCurrent() &&
    ((current(epoch, scope) && admission.scope === scope) ||
      // Exactly the verified operation's single routing-only rebind is allowed.
      // A later selection/ABA advances the epoch or retires the admission ticket.
      (generation === epoch + 1 &&
        admission.reboundFrom === scope &&
        admission.scope === get().sessionScope &&
        admission.scope === authService.getSessionScope()));

  function publish(
    user: User | null,
    displayUntil: number | null,
    retainedLocalAccess = false,
    remoteAdmission: (() => boolean) | null = null,
  ) {
    clearTimeout(expiryTimer);
    expiryTimer = undefined;
    publishedRuntimeCurrent = authService.captureLocalAdmissionGuard();
    set({
      user,
      displayUntil,
      retainedLocalAccess,
      remoteAdmission: user && !retainedLocalAccess ? remoteAdmission : null,
      isLoading: false,
      isInitialized: true,
      error: null,
    });
    if (!user || !displayUntil) return;
    const epoch = generation;
    expiryTimer = setTimeout(
      () => {
        if (epoch !== generation) return;
        // Retained admission is separate from the expired online display lease.
        set({ remoteAdmission: null });
        void restoreRetained(epoch, authService.getSessionScope()).then(() =>
          get().refreshUser(),
        );
      },
      Math.max(0, displayUntil - Date.now()),
    );
  }

  function publishVerified(admission: VerifiedUserAdmission) {
    const previous = get();
    const epoch = generation;
    const scope = authService.getSessionScope();
    const { user, isCurrent } = admission;
    let retired = false;
    const proof: () => boolean = () => {
      const state = get();
      // Timers may be suspended on native. Expiry must also close every send,
      // and a later backwards clock adjustment must not revive a retired proof.
      retired ||= !(
        scope !== null &&
        current(epoch, scope) &&
        state.remoteAdmission === proof &&
        state.user?.id === user?.id &&
        !state.retainedLocalAccess &&
        (state.displayUntil ?? 0) > Date.now() &&
        isCurrent()
      );
      return !retired;
    };
    // A successful same-owner profile refresh is not a new observed visit.
    const existing =
      previous.user?.id === admission.user?.id &&
      previous.sessionScope === scope &&
      previous.remoteAdmission?.()
        ? previous.remoteAdmission
        : null;
    publish(
      admission.user,
      admission.user ? Date.now() + CACHED_SESSION_LEASE_MS : null,
      false,
      existing ?? proof,
    );
    if (admission.capabilities) adoptProfileCapabilities(admission);
  }

  async function restoreRetained(epoch: number, scope: string | null) {
    const localCurrent = authService.captureLocalAdmissionGuard();
    const retained = await authService.getRetainedCurrentUser();
    if (!current(epoch, scope) || !localCurrent()) return false;
    publish(retained?.user ?? null, null, Boolean(retained));
    return Boolean(retained);
  }

  function refresh(): Promise<void> {
    const displayUntil = get().displayUntil;
    if (displayUntil !== null && displayUntil <= Date.now()) {
      set({
        user: null,
        displayUntil: null,
        retainedLocalAccess: false,
        remoteAdmission: null,
      });
    }
    if (refreshFlight && refreshFlightCurrent?.()) return refreshFlight;
    const epoch = generation;
    const scope = authService.getSessionScope();
    const localCurrent = authService.captureLocalAdmissionGuard();
    const currentRefresh = () => current(epoch, scope) && localCurrent();
    let flight: Promise<void>;
    flight = (async () => {
      try {
        if (!hasCurrentAdmission()) {
          // Restore admission even if a display-only user survived a runtime
          // change. That profile alone cannot admit the native tab navigator.
          const retained = await authService.getRetainedCurrentUser();
          if (!currentRefresh()) return;
          if (retained) {
            publish(retained.user, null, true);
          } else {
            const cached = await authService.getCachedCurrentUser();
            if (!currentRefresh()) return;
            if (cached)
              publish(cached.user, cached.verifiedAt + CACHED_SESSION_LEASE_MS);
            else publish(null, null);
          }
        }
        const admission = await authService.getCurrentUserWithAdmission();
        if (!acceptsAdmission(epoch, scope, admission)) return;
        if (admission.user) publishVerified(admission);
        else await restoreRetained(generation, admission.scope);
      } catch {
        if (!currentRefresh()) return;
        // A temporary verification failure neither logs out an admitted session
        // nor extends its lease. Confirmed rejection is null / token revocation.
        const until = get().displayUntil;
        if (!until || until <= Date.now()) {
          await restoreRetained(epoch, scope);
        } else {
          set({ isInitialized: true, isLoading: false });
        }
      }
    })().finally(() => {
      if (refreshFlight === flight) {
        refreshFlight = undefined;
        refreshFlightCurrent = undefined;
      }
    });
    refreshFlight = flight;
    refreshFlightCurrent = currentRefresh;
    return flight;
  }

  async function authenticate(
    work: (check: () => void) => Promise<unknown>,
    failure: string,
    preserveLocalAccess = false,
    requiredSubject?: string,
    beforePublish?: (verifiedScope: string) => void,
  ) {
    // Retire older verification/restore work, not the displayed local owner.
    cancelSessionWork();
    const epoch = generation;
    authenticationEpoch = epoch;
    const scope = authService.getSessionScope();
    set({
      ...(!preserveLocalAccess && {
        user: null,
        displayUntil: null,
        retainedLocalAccess: false,
        remoteAdmission: null,
      }),
      isLoading: true,
      error: null,
    });
    try {
      await work(() => {
        if (!current(epoch, scope)) throw new AuthRuntimeChangedError();
      });
      if (!current(epoch, scope)) throw new AuthRuntimeChangedError();
      const admission = await authService.getCurrentUserWithAdmission();
      if (!acceptsAdmission(epoch, scope, admission))
        throw new AuthRuntimeChangedError();
      if (preserveLocalAccess && !admission.user) {
        await restoreRetained(generation, admission.scope);
        throw new AuthSessionExpiredError();
      }
      if (requiredSubject && admission.user?.id !== requiredSubject)
        throw new AuthSessionExpiredError();
      if (admission.user && admission.scope) beforePublish?.(admission.scope);
      publishVerified(admission);
    } catch (error) {
      if (current(epoch, scope)) {
        set({
          ...(!preserveLocalAccess && {
            user: null,
            displayUntil: null,
            retainedLocalAccess: false,
            remoteAdmission: null,
          }),
          isLoading: false,
          isInitialized: true,
          error: failure,
        });
      }
      throw error;
    } finally {
      if (authenticationEpoch === epoch) authenticationEpoch = null;
    }
  }

  return {
    user: null,
    sessionScope: null,
    displayUntil: null,
    retainedLocalAccess: false,
    remoteAdmission: null,
    isLoading: false,
    isInitialized: false,
    error: null,

    login: (email, password) =>
      authenticate(() => authService.login(email, password), "Login failed"),
    loginWithProvider: async (session, expectedScope, beforePublish) => {
      const subject = String(session.user_id);
      if (
        expectedScope &&
        (get().sessionScope !== expectedScope ||
          authService.getSessionScope() !== expectedScope ||
          get().user?.id !== subject)
      )
        throw new AuthRuntimeChangedError();
      await authenticate(
        () => authService.loginWithProvider(session),
        "Login failed",
        Boolean(expectedScope),
        subject,
        beforePublish,
      );
    },
    reauthenticate: async (password, expectedScope) => {
      const { user, sessionScope } = get();
      if (
        !user ||
        sessionScope !== expectedScope ||
        authService.getSessionScope() !== expectedScope
      )
        throw new AuthRuntimeChangedError();
      // Renew the current owner without an account switch, playback teardown,
      // or a transient loss of local admission while the form is submitted.
      await authenticate(
        () => authService.reauthenticate(user.email, password),
        "Login failed",
        true,
      );
    },
    register: (payload) =>
      authenticate(async (check) => {
        await authService.register(payload);
        check();
        await authService.login(payload.email, payload.password);
      }, "Registration failed"),
    logout: async () => {
      // Do not let slow remote logout retain protected UI or clear a new account.
      get()._clearSession();
      await authService.logout();
    },
    changePassword: async (currentPassword, next) => {
      const epoch = generation;
      const scope = authService.getSessionScope();
      set({ isLoading: true, error: null });
      try {
        await authService.changePassword(currentPassword, next);
        if (current(epoch, scope)) set({ isLoading: false, error: null });
      } catch (error) {
        if (current(epoch, scope))
          set({ isLoading: false, error: "Password change failed" });
        throw error;
      }
    },
    refreshUser: refresh,
    clearError: () => set({ error: null }),
    _bindSession: (scope) => {
      if (scope === get().sessionScope) return;
      cancelSessionWork();
      set({
        sessionScope: scope,
        user: null,
        displayUntil: null,
        retainedLocalAccess: false,
        remoteAdmission: null,
        // Initialization is app-lifetime state. Resetting it during a submitted
        // login would unmount the form and lose its eventual failure feedback.
        isLoading: true,
        error: null,
      });
    },
    _clearSession: () => {
      cancelSessionWork();
      publish(null, null);
    },
    _initialize: async () => {
      // Retire the old unscoped Zustand user snapshot. Never restore it, even
      // briefly: it has neither token binding nor a verification timestamp.
      void Promise.resolve(
        zustandStorage.removeItem("noquitlingo-auth-store"),
      ).catch(() => undefined);
      // A hot update may preserve isInitialized while retiring the API proof.
      // Reconcile this runtime, but never race an explicit login/renewal owner.
      if (authenticationEpoch === generation) return;
      const state = get();
      if (
        state.isInitialized &&
        publishedRuntimeCurrent() &&
        state.sessionScope === authService.getSessionScope() &&
        (!state.user || hasCurrentAdmission())
      )
        return;
      set({ isLoading: true });
      await refresh();
    },
  };
});

export const selectUser = (state: AuthState) => state.user;
export const selectIsLoggedIn = (state: AuthState) => !!state.user;
export const selectIsAdmin = (state: AuthState) =>
  !state.retainedLocalAccess && state.user?.role === "admin";
