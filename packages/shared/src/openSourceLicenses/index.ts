import catalog from "./notices.json";

type Client = "android" | "ios" | "web" | "desktop";

export type LicenseNotice = {
  readonly name: string;
  readonly credit: string;
  readonly text: string;
};

export function readThirdPartyNotices(
  client: Client,
): readonly LicenseNotice[] {
  return catalog.thirdParty.filter((notice) => notice.clients.includes(client));
}
