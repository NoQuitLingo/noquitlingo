import { installDefaultReactI18nRuntime } from "@lumoralingo/i18n/react";
import { beforeEach } from "vitest";

import { initializeWebI18n } from "../i18n/webI18n";

const { runtime: defaultTestI18nRuntime } = await initializeWebI18n({
  preference: "en-US",
  storage: null,
  preferredLanguages: ["en-US"],
  document: null,
});
installDefaultReactI18nRuntime(defaultTestI18nRuntime);

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

function hasCompleteStorage(value: unknown): value is Storage {
  return Boolean(
    value &&
    typeof (value as Storage).getItem === "function" &&
    typeof (value as Storage).setItem === "function" &&
    typeof (value as Storage).removeItem === "function" &&
    typeof (value as Storage).clear === "function",
  );
}

function ensureLocalStorage() {
  const descriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage",
  );
  const currentStorage =
    descriptor && "value" in descriptor ? descriptor.value : undefined;

  if (hasCompleteStorage(currentStorage)) {
    return;
  }

  Object.defineProperty(globalThis, "localStorage", {
    value: createMemoryStorage(),
    configurable: true,
    writable: true,
  });
}

ensureLocalStorage();

beforeEach(async () => {
  ensureLocalStorage();
  await defaultTestI18nRuntime.changeLocale("en-US");
});
