import { describe, expect, it, vi } from "vitest";
import { verifyNanoArtifact } from "./integrity";
import {
  NanoPreparationController,
  withNanoDownloadFallback,
} from "./preparation";

const primary =
  "https://huggingface.co/KittenML/kitten-tts-2-nano/resolve/pinned-revision/voices_en.npz?download=true";
const mirror =
  "https://hf-mirror.com/KittenML/kitten-tts-2-nano/resolve/pinned-revision/voices_en.npz?download=true";

describe("Nano download source fallback", () => {
  it("uses a successful primary attempt without contacting the mirror", async () => {
    const download = vi.fn().mockResolvedValue("verified");

    await expect(withNanoDownloadFallback(primary, download)).resolves.toBe(
      "verified",
    );
    expect(download.mock.calls).toEqual([[primary]]);
  });

  it("retries a failed Hugging Face transfer at the same pinned mirror path", async () => {
    const download = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce("verified");

    await expect(withNanoDownloadFallback(primary, download)).resolves.toBe(
      "verified",
    );
    expect(download.mock.calls).toEqual([[primary], [mirror]]);
  });

  it("keeps preparation busy until a corrupt primary is replaced by verified mirror bytes", async () => {
    // SHA-256 of the independent, three-byte "abc" fixture.
    const asset = {
      bytes: 3,
      sha256:
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    };
    let finishMirror!: (data: Uint8Array) => void;
    const mirrorBytes = new Promise<Uint8Array>((resolve) => {
      finishMirror = resolve;
    });
    const download = vi
      .fn()
      .mockResolvedValueOnce(Uint8Array.from([0, 0, 0]))
      .mockReturnValueOnce(mirrorBytes);
    const controller = new NanoPreparationController(
      asset.bytes,
      async (report) => {
        await withNanoDownloadFallback(primary, async (url) => {
          report(0, "downloading");
          const bytes = await download(url);
          report(bytes.byteLength, "verifying");
          verifyNanoArtifact(asset, bytes);
        });
        return { persistent: true };
      },
    );
    const states: string[] = [];
    controller.subscribe(() => states.push(controller.getStatus()));

    const prepared = controller.ensure();
    await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(2));
    expect(controller.getStatus()).toBe("downloading");
    expect(states).not.toContain("error");
    finishMirror(Uint8Array.from([97, 98, 99]));

    await expect(prepared).resolves.toBe(true);
    expect(controller.getSnapshot()).toMatchObject({
      status: "ready",
      completedBytes: 3,
      persistent: true,
    });
    expect(states).not.toContain("error");
    expect(download.mock.calls).toEqual([[primary], [mirror]]);
  });

  it("reports failure after both sources fail without starting another retry", async () => {
    const failure = new Error("Mirror unavailable");
    const download = vi
      .fn()
      .mockRejectedValueOnce(new Error("Primary unavailable"))
      .mockRejectedValueOnce(failure);

    await expect(withNanoDownloadFallback(primary, download)).rejects.toBe(
      failure,
    );
    expect(download.mock.calls).toEqual([[primary], [mirror]]);
  });

  it.each([
    "/assets/english-frontend.json.gz",
    "https://huggingface.co.example.invalid/model.onnx",
  ])(
    "does not send a non-Hugging Face asset to the mirror: %s",
    async (url) => {
      const failure = new Error("Unavailable");
      const download = vi.fn().mockRejectedValue(failure);

      await expect(withNanoDownloadFallback(url, download)).rejects.toBe(
        failure,
      );
      expect(download.mock.calls).toEqual([[url]]);
    },
  );

  it("does not turn an aborted primary transfer into a mirror download", async () => {
    const aborted = Object.assign(new Error("Cancelled"), {
      name: "AbortError",
    });
    const download = vi.fn().mockRejectedValue(aborted);

    await expect(withNanoDownloadFallback(primary, download)).rejects.toBe(
      aborted,
    );
    expect(download.mock.calls).toEqual([[primary]]);
  });
});
