import { requireOptionalNativeModule } from "expo-modules-core";
import type {
  LocalDictionaryPort,
  LocalDictionaryRequest,
  LocalDictionaryResponse,
} from "@lumoralingo/shared/local-dictionaries";
import { validateLocalDictionaryRequest } from "@lumoralingo/shared/local-dictionaries";

type NativeContract = {
  addListener(
    event: "onCatalogChanged",
    listener: () => void,
  ): { remove(): void };
  isAvailable(): boolean;
  request(json: string): Promise<string>;
  publishLookupState?(
    settings: string,
    accessToken: string | null,
    expiresAt: number | null,
  ): boolean;
  retireLookupState?(): void;
};
const native = requireOptionalNativeModule<NativeContract>("LocalDictionaries");
export const localDictionaryPort: LocalDictionaryPort = {
  available: native?.isAvailable() === true,
  async request(
    request: LocalDictionaryRequest,
  ): Promise<LocalDictionaryResponse> {
    validateLocalDictionaryRequest(request);
    if (!native)
      return request.operation === "catalog"
        ? {
            status: "ok",
            data: {
              supported: false,
              qualified: false,
              folders: [],
              sources: [],
            },
          }
        : { status: "error", code: "unsupported" };
    return JSON.parse(
      await native.request(JSON.stringify(request)),
    ) as LocalDictionaryResponse;
  },
  subscribe(listener) {
    const subscription = native?.addListener("onCatalogChanged", listener);
    return () => subscription?.remove();
  },
};
export const isLocalDictionaryAvailable = () => native?.isAvailable() === true;

/** Optional on Android/old shells. Credentials are separate native arguments,
 * never merged into the nonsecret App Group JSON snapshot. */
export function publishNativeLookupState(
  settings: string,
  accessToken: string | null,
  expiresAt: number | null,
): boolean {
  try {
    return (
      native?.publishLookupState?.(settings, accessToken, expiresAt) === true
    );
  } catch {
    return false;
  }
}
export function retireNativeLookupState() {
  try {
    native?.retireLookupState?.();
  } catch {
    // An unavailable extension projection cannot break ordinary app sign-out.
  }
}
