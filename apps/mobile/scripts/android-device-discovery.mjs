export function parseAdbDevices(stdout) {
  return String(stdout)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("List of devices"))
    .map((line) => {
      const [serial, state] = line.split(/\s+/, 2);
      return { serial, state };
    });
}

export function selectAdbFallbackDevice(stdout, requestedId = null) {
  const readyDevices = parseAdbDevices(stdout).filter(
    ({ serial, state }) => serial && state === "device",
  );
  const selected = requestedId
    ? readyDevices.find(({ serial }) => serial === requestedId)
    : readyDevices[0];
  if (!selected) return null;

  const isEmulator = selected.serial.startsWith("emulator-");
  return {
    platform: "android",
    serial: selected.serial,
    state: selected.state,
    kind: isEmulator ? "emulator" : "device",
    isEmulator,
  };
}
