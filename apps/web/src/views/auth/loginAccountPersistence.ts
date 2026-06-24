import {
  beginLoginAccountAttemptSync,
  rollbackLoginAccountAttemptSync,
  type LoginAccountAttempt,
} from "@lumoralingo/shared";

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

type BeginLoginAccountAttemptInput = {
  email: string;
  backendBaseUrl: string;
};

export type { LoginAccountAttempt };

function resolveStorage(storage?: StorageLike): StorageLike | null {
  if (storage) {
    return storage;
  }
  if (typeof window === "undefined") {
    return null;
  }
  return window.localStorage;
}

function requireStorage(storage?: StorageLike): StorageLike {
  const resolvedStorage = resolveStorage(storage);
  if (!resolvedStorage) {
    throw new Error("Storage is unavailable");
  }
  return resolvedStorage;
}

export function beginLoginAccountAttempt(
  input: BeginLoginAccountAttemptInput,
  storage?: StorageLike,
): LoginAccountAttempt {
  return beginLoginAccountAttemptSync(input, requireStorage(storage));
}

export function rollbackLoginAccountAttempt(
  attempt: LoginAccountAttempt,
  storage?: StorageLike,
): void {
  const resolvedStorage = resolveStorage(storage);
  if (!resolvedStorage) {
    return;
  }
  rollbackLoginAccountAttemptSync(attempt, resolvedStorage);
}
