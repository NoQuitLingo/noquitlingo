import { expect, it } from "vitest";
import { readMobileProviderReceipt } from "./mobileProviderSignIn";

const callback = "lumoralingo://auth/provider-return";
const receipt = "a".repeat(43);
const handoff = `${callback}?receipt=${receipt}`;

it("accepts a provider receipt with or without the empty fragment returned by iOS", () => {
  expect(readMobileProviderReceipt(handoff, callback)).toBe(receipt);
  expect(readMobileProviderReceipt(`${handoff}#`, callback)).toBe(receipt);
});

it.each([
  `${handoff}#unexpected`,
  `${handoff}&receipt=${receipt}#`,
  `${handoff.slice(0, -1)}#`,
  `lumoralingo://auth/other?receipt=${receipt}#`,
])("rejects an invalid provider handoff: %s", (url) => {
  expect(readMobileProviderReceipt(url, callback)).toBeNull();
});
