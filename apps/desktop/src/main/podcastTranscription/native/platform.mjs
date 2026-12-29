// Shared by the staging script, Electron main and the disposable native worker.
export function transcriberTarget(platform, arch) {
  if (arch !== "arm64" && arch !== "x64") return;
  const folder = `${platform}-${arch}`;
  let backend;
  if (platform === "darwin") backend = arch === "arm64" ? "metal" : "cpu";
  else if (platform === "linux" || (platform === "win32" && arch === "x64"))
    backend = "cpu-vulkan";
  else return;
  return {
    folder,
    provider: `@transcribe-cpp/${folder}-${backend}`,
    koffi: `@koromix/koffi-${folder}`,
    binary: `${platform}_${arch}/koffi.node`,
    decoder:
      platform === "win32"
        ? "podcast_decoder.dll"
        : `libpodcast_decoder.${platform === "darwin" ? "dylib" : "so"}`,
  };
}

export function hardwareId(device) {
  if (device.deviceType === "cpu") return "cpu";
  if (device.deviceType === "gpu" || device.deviceType === "igpu") {
    // Apple silicon reports one integrated Metal GPU without a UUID or PCI ID.
    return (
      device.deviceUuid ||
      device.deviceId ||
      (device.kind === "metal" ? "metal" : undefined)
    );
  }
}

export function transcriberDevices(platform, devices) {
  const exact = new Map();
  for (const device of devices) {
    // Linux integrated Vulkan can return corrupt text after an i915 reset.
    // Keep it out of both manual selection and the engine's implicit Auto path.
    if (platform === "linux" && device.deviceType === "igpu") continue;
    const id = hardwareId(device);
    // A UUID is not guaranteed unique. Never bind an ambiguous selection.
    if (id) exact.set(id, exact.has(id) ? null : device);
  }
  const auto =
    platform === "linux"
      ? ([...exact].find(([, device]) => device?.deviceType === "gpu")?.[0] ??
        "cpu")
      : "auto";
  return { exact, auto };
}

// Reject URLs, UNC paths, Windows device paths and alternate data streams.
export function isLocalPath(value) {
  return (
    typeof value === "string" &&
    (process.platform === "win32"
      ? /^[a-z]:[\\/][^:\0]+$/i.test(value)
      : /^\/(?!\/)[^\0]+$/.test(value))
  );
}

export function isPodcastAudioPath(value) {
  return (
    isLocalPath(value) &&
    /\.(?:mp3|aac|m4a|mp4|wav|flac|ogg|opus|webm|mpeg|oga)$/i.test(value)
  );
}

// Other recognizers require separate Windows-only timing adapters.
export function supportsModel(platform, id) {
  return platform === "win32" || id === "nano" || id === "full";
}
