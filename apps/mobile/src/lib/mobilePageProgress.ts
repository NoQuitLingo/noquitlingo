import {
  createPageProgressStore,
  type PageProgressStore,
} from "@noquitlingo/shared";
import { mobileStorage, mobileMMKV } from "./mmkvStorage";

/** Business MMKV, deliberately outside disposable cacheDirectory SQLite stores.
 * Resolve the native owner only on use, not while importing an unrelated service. */
let store: PageProgressStore | undefined;
const getStore = () =>
  (store ??= createPageProgressStore({
    ...mobileStorage,
    keys: () => mobileMMKV.getAllKeys(),
  }));
export const mobilePageProgressStore: PageProgressStore = {
  read: (key) => getStore().read(key),
  compareAndSet: (key, expected, next) =>
    getStore().compareAndSet(key, expected, next),
  keys: () => getStore().keys(),
};
