import { randomUUID } from "expo-crypto";
import { createAiConsentStore } from "@noquitlingo/shared";
import { mobileMMKV, mobileStorage } from "../../lib/mmkvStorage";

export const mobileConsent = createAiConsentStore({
  getItem: (key) => mobileStorage.getItem(key),
  setItem: (key, value) => mobileStorage.setItem(key, value),
  removeItem: (key) => mobileStorage.removeItem(key),
  randomUUID,
  subscribe(listener) {
    const subscription = mobileMMKV.addOnValueChangedListener(listener);
    return () => subscription.remove();
  },
});
export const { bindAiConsentSync, readAiConsentIntents } = mobileConsent;
