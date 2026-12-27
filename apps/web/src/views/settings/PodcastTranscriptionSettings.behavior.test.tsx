import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { PodcastTranscriptionApi } from "../../../../desktop/src/shared/podcastTranscription";
import { ToastProvider } from "../../components/ui/Toast";
import { getDesktopPodcastTranscription } from "../../utils/desktopBridge";
import { getPodcastDevicePreferences } from "../../utils/devicePodcast";
import { PodcastTranscriptionSettings } from "./PodcastTranscriptionSettings";

const nano = "Cohere Transcribe 2.0 Nano";
const full = "Cohere Transcribe 2.0";
const gpu = { id: "vulkan:1", name: "NVIDIA GeForce RTX 4070" };
const models = [
  { id: "nano", bytes: 512 * 1024 ** 2, installed: false },
  { id: "full", bytes: 2 * 1024 ** 3, installed: true },
  { id: "faster-whisper-large-v3", bytes: 3089595801, installed: false },
  { id: "fun-asr-nano-2512", bytes: 1155710369, installed: false },
  { id: "qwen3-asr-1.7b", bytes: 4032006426, installed: false },
];

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

async function setup() {
  const user = userEvent.setup();
  const unsubscribe = vi.fn();
  const api = {
    models: vi.fn().mockResolvedValue(models),
    devices: vi.fn().mockResolvedValue([gpu]),
    subscribe: vi
      .fn<PodcastTranscriptionApi["subscribe"]>()
      .mockReturnValue(unsubscribe),
    install: vi.fn(),
    cancelInstall: vi.fn(),
    removeModel: vi.fn(),
  };
  vi.stubGlobal("noQuitLingoDesktop", { podcastTranscription: api });
  const mount = () =>
    render(
      <ToastProvider>
        <PodcastTranscriptionSettings api={getDesktopPodcastTranscription()!} />
      </ToastProvider>,
    );
  const view = mount();
  await user.click(screen.getByRole("button", { name: "On this device" }));
  await screen.findByRole("radio", { name: nano });
  return { user, api, unsubscribe, mount, view };
}

it("saves explicit model and GPU choices without downloading or falling back when the GPU disappears", async () => {
  const { user, api, mount, view } = await setup();
  expect(screen.getByRole("radio", { name: nano })).toBeChecked();
  expect(screen.getByText("512 MB")).toBeInTheDocument();
  expect(screen.getByText("2 GB")).toBeInTheDocument();
  await user.click(screen.getByRole("radio", { name: full }));
  await user.click(screen.getByRole("button", { name: "Auto" }));
  await user.click(screen.getByRole("button", { name: gpu.name }));
  expect(screen.getByRole("radio", { name: /Faster Whisper/ })).toBeDisabled();
  view.unmount();
  api.devices.mockResolvedValue([]);
  mount();
  const unavailable = await screen.findByRole("button", {
    name: "Selected GPU unavailable",
  });
  expect(getPodcastDevicePreferences()).toEqual({
    provider: "device",
    model: "full",
    hardware: gpu.id,
  });
  expect(api.install).not.toHaveBeenCalled();
  await user.click(unavailable);
  await user.click(screen.getByRole("button", { name: "CPU" }));
  expect(getPodcastDevicePreferences().hardware).toBe("cpu");
  await user.click(screen.getByRole("button", { name: "Cloud" }));
  expect(screen.queryByRole("radio", { name: full })).toBeNull();
  expect(getPodcastDevicePreferences().provider).toBe("cloud");
});

it("shows timing and hardware limits and retains each engine choice without auto-installing", async () => {
  const { user, api, view, mount } = await setup();
  expect(
    within(screen.getByRole("group", { name: nano })).getByText("Word timing"),
  ).toBeVisible();
  for (const [name, id] of [
    ["Faster Whisper large-v3", "faster-whisper-large-v3"],
    ["Fun-ASR-Nano-2512", "fun-asr-nano-2512"],
    ["Qwen3-ASR 1.7B + Qwen3 Forced Aligner 0.6B", "qwen3-asr-1.7b"],
  ]) {
    const row = within(screen.getByRole("group", { name }));
    expect(
      row.getByText(
        id === "fun-asr-nano-2512" ? "Token timing" : "Word timing",
      ),
    ).toBeVisible();
    if (id === "faster-whisper-large-v3")
      expect(row.getByText("CPU only")).toBeVisible();
    await user.click(row.getByRole("radio"));
    expect(getPodcastDevicePreferences().model).toBe(id);
  }
  view.unmount();
  mount();
  expect(await screen.findByRole("radio", { name: /Qwen3-ASR/ })).toBeChecked();
  expect(api.install).not.toHaveBeenCalled();
});

it("tracks only the chosen model's progress, reattaches on return, and cancels without a failure notice", async () => {
  const { user, api, unsubscribe, mount, view } = await setup();
  const task = Promise.withResolvers<void>();
  api.install.mockReturnValue(task.promise);
  api.cancelInstall.mockImplementation(async () =>
    task.reject(new Error("cancelled")),
  );
  await user.click(screen.getByRole("button", { name: `Download ${nano}` }));
  const progress = api.subscribe.mock.calls[0][0];
  act(() => {
    progress({ type: "install", model: "nano", received: 128 * 1024 ** 2 });
    progress({ type: "install", model: "full", received: 1 });
  });
  expect(
    screen.getByRole("progressbar", { name: `Download progress for ${nano}` }),
  ).toHaveAttribute("aria-valuenow", "25");
  view.unmount();
  expect(unsubscribe).toHaveBeenCalled();
  mount();
  expect(await screen.findByText("25%")).toBeInTheDocument();
  await user.click(
    screen.getByRole("button", { name: `Cancel download for ${nano}` }),
  );
  expect(api.cancelInstall).toHaveBeenCalledWith("nano");
  expect(
    await screen.findByRole("button", { name: `Download ${nano}` }),
  ).toBeEnabled();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(api.install).toHaveBeenCalledExactlyOnceWith("nano");
});

it("reports a safe installation failure, supports retry, and confirms removal without changing the model selection", async () => {
  const { user, api } = await setup();
  const row = within(screen.getByRole("group", { name: nano }));
  api.install
    .mockRejectedValueOnce(new Error("disk C:/private"))
    .mockResolvedValueOnce(undefined);
  await user.click(row.getByRole("button", { name: `Download ${nano}` }));
  const notice = await screen.findByRole("alert");
  expect(notice).toHaveTextContent("Model not installed");
  expect(notice).not.toHaveTextContent("C:/private");
  api.models.mockResolvedValueOnce(
    models.map((model) => ({ ...model, installed: true })),
  );
  await user.click(row.getByRole("button", { name: `Download ${nano}` }));
  expect(await row.findByText("Installed")).toBeInTheDocument();
  expect(screen.queryByRole("alert")).toBeNull();
  await user.click(row.getByRole("button", { name: "Remove" }));
  const dialog = screen.getByRole("dialog", { name: `Remove ${nano}?` });
  expect(dialog).toHaveTextContent("saved transcripts will stay here");
  expect(api.removeModel).not.toHaveBeenCalled();
  await user.click(within(dialog).getByRole("button", { name: "Remove" }));
  expect(api.removeModel).toHaveBeenCalledExactlyOnceWith("nano");
  expect(
    await row.findByRole("button", { name: `Download ${nano}` }),
  ).toBeEnabled();
  expect(row.getByRole("radio", { name: nano })).toBeChecked();
});
