import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function setLinuxAutoLaunch(
  configHome: string,
  executable: string,
  enabled: boolean,
): void {
  const dir = join(configHome, "autostart");
  const entry = join(dir, "noquitlingo-autostart.desktop");
  if (!enabled) {
    rmSync(entry, { force: true });
    return;
  }

  // Exec is a desktop entry, not a shell command. Escape the quoted argument
  // first, then escape backslashes for the key file itself.
  if (!executable.startsWith("/") || /[\r\n]/.test(executable)) {
    throw new Error("Invalid desktop executable path");
  }
  // GLib checks the first token before expanding %% field codes.
  const command = executable
    .replace(/[\\"`$]/g, "\\$&")
    .replaceAll("\\", "\\\\")
    .replaceAll("%", "%%");
  mkdirSync(dir, { recursive: true });
  const temporary = `${entry}.${process.pid}.tmp`;
  writeFileSync(
    temporary,
    `[Desktop Entry]\nType=Application\nName=NoQuitLingo\nExec=/usr/bin/env "${command}"\n`,
    { flag: "wx", mode: 0o600 },
  );
  try {
    renameSync(temporary, entry);
  } finally {
    rmSync(temporary, { force: true });
  }
}
