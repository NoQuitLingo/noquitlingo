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
              policy: "local-only",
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
