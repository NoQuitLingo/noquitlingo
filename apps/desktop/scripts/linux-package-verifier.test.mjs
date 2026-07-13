import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { verifyLinuxPackage } from "./verify-linux-package.mjs";

if (process.platform !== "linux") {
  console.log("Linux package verifier tests skipped: non-Linux host.");
  process.exit(0);
}

function writeFixtureFile(root, relativePath, content, mode = 0o644) {
  const filePath = join(root, relativePath);
  mkdirSync(join(filePath, ".."), { recursive: true });
  writeFileSync(filePath, content, { mode });
  chmodSync(filePath, mode);
  return filePath;
}

function createPackageTree(root) {
  const control = `Package: lumoralingo
Version: 0.1.0
License: AGPL-3.0-only
Vendor: LumoraLingo Team <maintainer@example.com>
Architecture: amd64
Maintainer: LumoraLingo Team <maintainer@example.com>
Installed-Size: 1
Depends: libgtk-3-0
Section: education
Priority: optional
Homepage: https://github.com/AHGGG/lumoralingo
Description: AI-powered English learning desktop application
 LumoraLingo desktop shell
`;
  const postinst = `#!/bin/bash
if ! { [[ -L /proc/self/ns/user ]] && unshare --user true; }; then
  chmod 4755 '/opt/LumoraLingo/chrome-sandbox' || true
else
  chmod 0755 '/opt/LumoraLingo/chrome-sandbox' || true
fi
if apparmor_status --enabled > /dev/null 2>&1; then
  APPARMOR_PROFILE_SOURCE='/opt/LumoraLingo/resources/apparmor-profile'
  APPARMOR_PROFILE_TARGET='/etc/apparmor.d/lumoralingo'
  if apparmor_parser --skip-kernel-load --debug "$APPARMOR_PROFILE_SOURCE"; then
    cp -f "$APPARMOR_PROFILE_SOURCE" "$APPARMOR_PROFILE_TARGET"
    if ! { [ -x '/usr/bin/ischroot' ] && /usr/bin/ischroot; } && hash apparmor_parser 2>/dev/null; then
      apparmor_parser --replace "$APPARMOR_PROFILE_TARGET"
    fi
  fi
fi
`;
  const postrm = `#!/bin/bash
APPARMOR_PROFILE_DEST='/etc/apparmor.d/lumoralingo'
apparmor_parser --remove "$APPARMOR_PROFILE_DEST" || true
`;
  const profile = `abi <abi/4.0>,
include <tunables/global>
profile "lumoralingo" "/opt/LumoraLingo/lumoralingo" flags=(unconfined) {
  userns,
}
`;
  const desktop = `[Desktop Entry]
Name=LumoraLingo
Exec=/opt/LumoraLingo/lumoralingo %U
Terminal=false
Type=Application
Icon=lumoralingo
Categories=Education;
`;

  writeFixtureFile(root, "DEBIAN/control", control);
  writeFixtureFile(root, "DEBIAN/postinst", postinst, 0o755);
  writeFixtureFile(root, "DEBIAN/postrm", postrm, 0o755);
  writeFixtureFile(root, "opt/LumoraLingo/lumoralingo", "\x7fELFfixture", 0o755);
  writeFixtureFile(root, "opt/LumoraLingo/chrome-sandbox", "\x7fELFfixture", 0o755);
  writeFixtureFile(
    root,
    "opt/LumoraLingo/resources/backend/lumoralingo-backend",
    "\x7fELFfixture",
    0o755,
  );
  writeFixtureFile(
    root,
    "opt/LumoraLingo/resources/backend/lumoralingo-dictionary-service",
    "\x7fELFfixture",
    0o755,
  );
  writeFixtureFile(root, "opt/LumoraLingo/resources/app.asar", "fixture-asar");
  writeFixtureFile(root, "opt/LumoraLingo/resources/apparmor-profile", profile);
  writeFixtureFile(
    root,
    "opt/LumoraLingo/resources/backend/start-backend.sh",
    "#!/bin/sh\nexec /opt/LumoraLingo/resources/backend/lumoralingo-backend\n",
    0o755,
  );
  writeFixtureFile(
    root,
    "opt/LumoraLingo/resources/backend/start-dictionary.sh",
    "#!/bin/sh\nexec /opt/LumoraLingo/resources/backend/lumoralingo-dictionary-service\n",
    0o755,
  );
  return writeFixtureFile(
    root,
    "usr/share/applications/lumoralingo.desktop",
    desktop,
  );
}

function buildDeb(packageRoot, outputPath) {
  const result = spawnSync(
    "dpkg-deb",
    ["--build", "--root-owner-group", packageRoot, outputPath],
    { encoding: "utf8", shell: false },
  );
  assert.equal(result.status, 0, result.stderr);
}

const testRoot = mkdtempSync(join(tmpdir(), "lumoralingo-deb-fixture-"));
try {
  const packageRoot = join(testRoot, "package");
  const desktopPath = createPackageTree(packageRoot);
  const validDeb = join(testRoot, "valid.deb");
  buildDeb(packageRoot, validDeb);

  const validReport = await verifyLinuxPackage({
    debPath: validDeb,
    verifyRuntime: false,
    writeChecksum: true,
  });
  assert.equal(validReport.packageName, "lumoralingo");
  assert.match(validReport.checksum, /^[a-f0-9]{64}$/);
  assert.equal(
    readFileSync(validReport.checksumPath, "utf8"),
    `${validReport.checksum}  ${basename(validDeb)}\n`,
  );

  const unsafeDesktop = readFileSync(desktopPath, "utf8").replace(
    "lumoralingo %U",
    "lumoralingo --no-sandbox %U",
  );
  writeFileSync(desktopPath, unsafeDesktop);
  const unsafeDeb = join(testRoot, "unsafe-flag.deb");
  buildDeb(packageRoot, unsafeDeb);
  await assert.rejects(
    verifyLinuxPackage({
      debPath: unsafeDeb,
      verifyRuntime: false,
      writeChecksum: false,
    }),
    /--no-sandbox|Exec=/,
  );

  writeFileSync(
    desktopPath,
    unsafeDesktop.replace("lumoralingo --no-sandbox %U", "lumoralingo %U"),
  );
  chmodSync(join(packageRoot, "opt/LumoraLingo/chrome-sandbox"), 0o4755);
  const suidDeb = join(testRoot, "unsafe-suid.deb");
  buildDeb(packageRoot, suidDeb);
  await assert.rejects(
    verifyLinuxPackage({
      debPath: suidDeb,
      verifyRuntime: false,
      writeChecksum: false,
    }),
    /0755|rws/,
  );

  console.log("Desktop Linux package verifier tests passed.");
} finally {
  rmSync(testRoot, { recursive: true, force: true });
}
