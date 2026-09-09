/** undefined: account runtime; null: local runtime being retired/resolved. */
export type DesktopLocalAuthRuntime = {
  profileId: string;
  backendBaseUrl: string;
};

let runtime: DesktopLocalAuthRuntime | null | undefined;

export function getDesktopLocalAuthRuntime() {
  return runtime;
}

export function setDesktopLocalAuthRuntime(
  next: DesktopLocalAuthRuntime | null | undefined,
) {
  runtime = next;
}
