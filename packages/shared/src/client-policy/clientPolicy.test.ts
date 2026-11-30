import type { ClientPolicy } from "@lumoralingo/api";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bindClientPolicyAdmission,
  ensurePodcastAudioRelayAllowed,
} from "./index";

const api = vi.hoisted(() => ({
  scope: null as string | null,
  readPolicy:
    vi.fn<
      (scope: string, signal: AbortSignal) => Promise<ClientPolicy | null>
    >(),
}));

vi.mock("@lumoralingo/api", () => ({
  readClientPolicy: api.readPolicy,
  authService: {
    getSessionScope: () => api.scope,
    captureLocalAdmissionGuard: () => {
      const captured = api.scope;
      return () => captured === api.scope;
    },
  },
}));

const policy = (relay: boolean): ClientPolicy => ({
  podcast_audio: { relay_allowed: relay },
  podcast_rss: { fetch_mode: "server" },
  beta: { opt_in_available: false },
});

let unbind: (() => void) | undefined;

function bindAdmission() {
  let epoch = 0;
  const listeners = new Set<() => void>();
  unbind = bindClientPolicyAdmission({
    getAdmission: () => ({ scope: api.scope, epoch }),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  return (scope: string) => {
    api.scope = scope;
    epoch += 1;
    listeners.forEach((listener) => listener());
  };
}

afterEach(() => {
  unbind?.();
  unbind = undefined;
  api.scope = null;
  api.readPolicy.mockReset();
});

describe("client policy admission", () => {
  it("denies without admission and shares the first scoped policy read", async () => {
    const admit = bindAdmission();
    await expect(ensurePodcastAudioRelayAllowed()).resolves.toBe(false);
    expect(api.readPolicy).not.toHaveBeenCalled();

    admit("server-a:account-1");
    api.readPolicy.mockResolvedValue(policy(true));
    await expect(
      Promise.all([
        ensurePodcastAudioRelayAllowed(),
        ensurePodcastAudioRelayAllowed(),
      ]),
    ).resolves.toEqual([true, true]);
    expect(api.readPolicy).toHaveBeenCalledTimes(1);
    expect(api.readPolicy).toHaveBeenCalledWith(
      "server-a:account-1",
      expect.any(AbortSignal),
    );
  });

  it("ignores late permission from a retired account", async () => {
    const admit = bindAdmission();
    admit("server-a:account-1");
    let completeOldRead!: (value: ClientPolicy) => void;
    api.readPolicy.mockReturnValueOnce(
      new Promise((resolve) => {
        completeOldRead = resolve;
      }),
    );
    const pending = ensurePodcastAudioRelayAllowed();
    const [, oldSignal] = api.readPolicy.mock.calls[0];

    admit("server-a:account-2");
    api.readPolicy.mockResolvedValue(policy(false));
    await expect(ensurePodcastAudioRelayAllowed()).resolves.toBe(false);
    expect(oldSignal.aborted).toBe(true);

    completeOldRead(policy(true));
    await expect(pending).resolves.toBe(false);
    await expect(ensurePodcastAudioRelayAllowed()).resolves.toBe(false);
  });
});
