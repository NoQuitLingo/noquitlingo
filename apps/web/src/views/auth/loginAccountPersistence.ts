import {
  createOrUpdateAccountProfile,
  readAccountRegistry,
  removeAccountProfile,
  setActiveAccount,
} from "../../auth/accountProfiles";

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

type BeginLoginAccountAttemptInput = {
  email: string;
  backendBaseUrl: string;
};

export type LoginAccountAttempt = {
  accountId: string;
  createdNewAccount: boolean;
  previousActiveAccountId: string | null;
};

function findExistingAccountId(
  email: string,
  backendBaseUrl: string,
  storage?: StorageLike,
): string | null {
  const registry = readAccountRegistry(storage);
  const existing = registry.accounts.find(
    (item) =>
      item.email.toLowerCase() === email.toLowerCase() &&
      item.backendBaseUrl === backendBaseUrl,
  );
  return existing?.id || null;
}

export function beginLoginAccountAttempt(
  input: BeginLoginAccountAttemptInput,
  storage?: StorageLike,
): LoginAccountAttempt {
  const registry = readAccountRegistry(storage);
  const existingId = findExistingAccountId(
    input.email,
    input.backendBaseUrl,
    storage,
  );

  const account = createOrUpdateAccountProfile(
    {
      email: input.email,
      backendBaseUrl: input.backendBaseUrl,
    },
    storage,
  );

  setActiveAccount(account.id, storage);

  return {
    accountId: account.id,
    createdNewAccount: !existingId,
    previousActiveAccountId: registry.activeAccountId,
  };
}

export function rollbackLoginAccountAttempt(
  attempt: LoginAccountAttempt,
  storage?: StorageLike,
): void {
  if (attempt.createdNewAccount) {
    removeAccountProfile(attempt.accountId, storage);
    if (attempt.previousActiveAccountId) {
      setActiveAccount(attempt.previousActiveAccountId, storage);
    }
  }
}
