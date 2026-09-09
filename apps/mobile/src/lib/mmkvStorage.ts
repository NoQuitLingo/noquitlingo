import { createMMKV } from "react-native-mmkv";

export const mobileMMKV = createMMKV({
  id: "lumoralingo-mobile",
});

export const mobileStorage = {
  getItem(key: string): string | null {
    return mobileMMKV.getString(key) ?? null;
  },
  setItem(key: string, value: string): void {
    mobileMMKV.set(key, value);
  },
  removeItem(key: string): void {
    mobileMMKV.remove(key);
  },
};

export const mobileStorageAsync = {
  readReadingProgressKeys(): readonly string[] {
    return mobileMMKV.getAllKeys();
  },
  async getItem(key: string): Promise<string | null> {
    return mobileStorage.getItem(key);
  },
  async setItem(key: string, value: string): Promise<void> {
    mobileStorage.setItem(key, value);
  },
  async removeItem(key: string): Promise<void> {
    mobileStorage.removeItem(key);
  },
};
