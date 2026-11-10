import { requireOptionalNativeModule } from "expo";
import { AppState, Platform } from "react-native";

interface NativeLookup {
  getRequestId(): string | null;
  consume(id: string): Promise<string | null>;
  complete(id: string, returnToSource: boolean): Promise<boolean>;
  addListener(
    name: "onRequestChanged",
    listener: () => void,
  ): { remove(): void };
}
const native =
  Platform.OS === "android"
    ? requireOptionalNativeModule<NativeLookup>("StandaloneLookup")
    : null;
const requestIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function externalLookupRequestId(value: unknown): string | null {
  return typeof value === "string" && requestIdPattern.test(value)
    ? value
    : null;
}
export function getNativeLookupRequestId(): string | null {
  return externalLookupRequestId(native?.getRequestId());
}
export function subscribeNativeLookup(listener: () => void) {
  const subscription = native?.addListener("onRequestChanged", listener);
  return () => subscription?.remove();
}
export function isNativeLookupCurrent(id: string) {
  return (
    getNativeLookupRequestId() === id && AppState.currentState === "active"
  );
}

/** Delay consumption/submission until foreground; close/replacement releases the wait. */
export function readNativeLookup(id: string): Promise<string | null> {
  if (!native || getNativeLookupRequestId() !== id)
    return Promise.resolve(null);
  return new Promise((resolve) => {
    let started = false;
    let app: { remove(): void } | undefined;
    let unsubscribe = () => {};
    const cleanup = () => {
      app?.remove();
      unsubscribe();
    };
    const attempt = () => {
      if (started) return;
      if (getNativeLookupRequestId() !== id) {
        started = true;
        cleanup();
        resolve(null);
        return;
      }
      if (AppState.currentState !== "active") return;
      started = true;
      cleanup();
      void native.consume(id).then(
        (text) => resolve(isNativeLookupCurrent(id) ? text : null),
        () => resolve(null),
      );
    };
    app = AppState.addEventListener("change", attempt);
    unsubscribe = subscribeNativeLookup(attempt);
    attempt();
  });
}
export async function completeNativeLookup(
  id: string,
  returnToSource: boolean,
) {
  if (!native || getNativeLookupRequestId() !== id) return false;
  return native.complete(id, returnToSource);
}
