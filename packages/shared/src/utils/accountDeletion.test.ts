import { expect, it } from "vitest";
import {
  accountProfileMatchesScope,
  accountStorageKeyMatches,
  eraseAccountStorageKeys,
} from "./accountDeletion";
import { createCacheScope } from "../clientCache/identity";
import {
  forgetVerifiedAccountOwner,
  ACCOUNT_OWNERS_STORAGE_KEY,
} from "./accountOwners";

const scope = createCacheScope("https://api.test", "a");
it("does not remove a saved profile rebound to a different backend", () => {
  expect(
    accountProfileMatchesScope(
      { id: "a", backendBaseUrl: "https://api.test/" },
      scope,
    ),
  ).toBe(true);
  expect(
    accountProfileMatchesScope(
      { id: "a", backendBaseUrl: "https://other.test" },
      scope,
    ),
  ).toBe(false);
  expect(accountProfileMatchesScope(undefined, scope)).toBe(false);
});
it("erases only exact scoped bookmark, preference and delegated keys", async () => {
  const prefix =
    "noquitlingo:content-progress-pending:v1:a:https%3A%2F%2Fapi.test:";
  const keys = [
    prefix + "epub:book",
    prefix + "epub:book:write:one",
    "synced_preferences:https%3A%2F%2Fapi.test:a:default",
    `offline_episodes::${encodeURIComponent(scope)}`,
    `live-assistant-enabled:v1:${scope}`,
    `live-assistant-text-chat:v1:${scope}`,
    `live-assistant-tools:v1:${scope}`,
    `live-assistant-enabled:v1:${createCacheScope("https://other.test", "a")}`,
    "unrelated-global-setting",
    prefix.replace(":a:", ":aa:") + "epub:book",
  ];
  const values = new Map(keys.map((key) => [key, "data"]));
  await eraseAccountStorageKeys(
    {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => {
        values.set(key, value);
      },
      removeItem: (key) => {
        values.delete(key);
      },
    },
    keys,
    scope,
  );
  expect([...values.keys()]).toEqual(keys.slice(7));
  expect(
    accountStorageKeyMatches(
      keys[0],
      createCacheScope("http://desktop.local", "local:one"),
    ),
  ).toBe(false);
});

it("forgets only the verified principal and refuses another owner's namespace", async () => {
  const owners = [
    {
      backendBaseUrl: "https://api.test",
      subject: "17",
      profileId: "a",
      email: "erase@example.test",
      createdAt: "now",
    },
    {
      backendBaseUrl: "https://api.test",
      subject: "18",
      profileId: "b",
      email: "keep@example.test",
      createdAt: "now",
    },
  ];
  const values = new Map([
    [ACCOUNT_OWNERS_STORAGE_KEY, JSON.stringify({ version: 1, owners })],
  ]);
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
  await expect(
    forgetVerifiedAccountOwner(storage, scope, "18"),
  ).rejects.toThrow("Account ownership changed");
  expect(
    JSON.parse(values.get(ACCOUNT_OWNERS_STORAGE_KEY)!).owners,
  ).toHaveLength(2);
  await forgetVerifiedAccountOwner(storage, scope, "17");
  expect(JSON.parse(values.get(ACCOUNT_OWNERS_STORAGE_KEY)!).owners).toEqual([
    owners[1],
  ]);
});
