type StoredValue = string | number | boolean | ArrayBuffer;
type Listener = (key: string) => void;

type MockStore = {
  listeners: Set<Listener>;
  values: Map<string, StoredValue>;
};

const stores = new Map<string, MockStore>();

const getStore = (id: string) => {
  const existing = stores.get(id);
  if (existing) {
    return existing;
  }
  const store = {
    listeners: new Set<Listener>(),
    values: new Map<string, StoredValue>(),
  };
  stores.set(id, store);
  return store;
};

const notifyListeners = (store: MockStore, key: string) => {
  store.listeners.forEach((listener) => listener(key));
};

export function createMMKV(config?: { id?: string }) {
  const store = getStore(config?.id || "default");

  return {
    addOnValueChangedListener(listener: Listener) {
      store.listeners.add(listener);
      return {
        remove: () => {
          store.listeners.delete(listener);
        },
      };
    },
    clearAll() {
      const keys = Array.from(store.values.keys());
      store.values.clear();
      keys.forEach((key) => notifyListeners(store, key));
    },
    contains(key: string) {
      return store.values.has(key);
    },
    remove(key: string) {
      store.values.delete(key);
      notifyListeners(store, key);
    },
    getAllKeys() {
      return Array.from(store.values.keys());
    },
    getBoolean(key: string) {
      const value = store.values.get(key);
      return typeof value === "boolean" ? value : undefined;
    },
    getNumber(key: string) {
      const value = store.values.get(key);
      return typeof value === "number" ? value : undefined;
    },
    getString(key: string) {
      const value = store.values.get(key);
      return typeof value === "string" ? value : undefined;
    },
    set(key: string, value: StoredValue) {
      store.values.set(key, value);
      notifyListeners(store, key);
    },
  };
}

export function __resetMMKV() {
  stores.forEach((store) => {
    store.values.clear();
    store.listeners.clear();
  });
}
