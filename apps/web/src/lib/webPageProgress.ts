import { getNativePdfSession } from "./nativePdfSession";
import { createNativePdfProgressStore } from "./nativePdfProgressStore";
import { createIndexedDbPageProgressStore } from "./indexedDbPageProgress";

const browserStore = createIndexedDbPageProgressStore();
let native:
  | { session: object; store: ReturnType<typeof createNativePdfProgressStore> }
  | undefined;
export function getWebPageProgressStore() {
  const session = getNativePdfSession();
  if (!session) return browserStore;
  if (native?.session !== session) {
    native?.store.dispose();
    native = { session, store: createNativePdfProgressStore(session) };
  }
  return native.store;
}
