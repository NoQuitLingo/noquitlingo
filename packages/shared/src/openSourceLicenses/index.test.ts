import { expect, it } from "vitest";
import { readThirdPartyNotices } from "./index";

it("includes Android icon notices and native reader notices only on the clients that ship them", () => {
  const includedOn = (name: string) =>
    (["android", "ios", "web", "desktop"] as const).filter((client) =>
      readThirdPartyNotices(client).some((notice) => notice.name === name),
    );

  expect(includedOn("Material Design icons")).toEqual(["android"]);
  expect(includedOn("mdictlib")).toEqual(["android", "ios", "desktop"]);
  expect(includedOn("React Router")).toEqual(["web", "desktop"]);
});
