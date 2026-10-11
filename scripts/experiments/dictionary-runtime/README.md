# Offline dictionary runtime qualification experiments

**Synthetic, throwaway diagnostics—not production adapters or release gates.** See
[the measured follow-up](../../../docs/plans/linked-dictionary-runtime-follow-up.md)
and [current plan](../../../docs/plans/linked-dictionary-compatibility-runtime.md).
These sources preserve the stock-engine/termination experiments without licensed
assets, downloaded binaries, private corpus bytes or device/account data.

**Historical Android experiments:** the current implementation uses an ordinary
WebView with a deliberately weaker network guarantee. Do not restore the
`android-popup/` custom service/remote-surface templates into the app; they are
retained only to reproduce the previous failed candidate.

## Scope and safety

- Tested: Windows x64 Electron **44.7.0 / Chromium 152.0.7977.130**; one physical
  Android **16 / API 36**, WebView **153.0.8010.36**, AndroidX WebKit **1.14.0**.
- The standalone runners do not qualify real RN popup composition. The separate
  `android-popup/` templates were later tested in the actual popup with blocking
  failures; see below. No claim for other OS/provider versions, complete DNS or
  hostile-context coverage, actual MDX reading, or real pronunciation codecs.
- Run from the repository root, in an **ignored copy**, never in this source folder.
  The scripts write profiles/builds/receipts alongside their own files.
- The standalone Android runner installs only the fresh package
  `com.lumoralingo.dictionaryqualificationprobe`. Refuses to replace an existing
  package; `--update-owned` checks the installed APK hash and signing identity.
- Use a selected test device. Do not uninstall/clear any existing LumoraLingo app,
  alter radios/proxies/DNS, or change the WebView provider.
- Loopback listeners only. TLS and QUIC handshakes can be observed without an
  external service, valid server certificate or successful application response.
- The lifecycle fixture deliberately enters an infinite JS loop and plays a short
  quiet synthetic Web Audio tone. Host deadlines/retirement do not use publisher
  cooperation. No debugger/native bridge is exposed to the fixture.
- Fixtures use fixed finite resources, **not** the production resource broker.
  Delayed responses simulate work; they do not test actual reader cancellation.
- `network` mode deliberately admits controlled listener URLs in CSP to measure
  the engine header independently. `final` mode adds local-only CSP and URL-request
  blocking. Do not copy the test-only autoplay permission into production.

## Prepare an ignored workspace

For example, in Git Bash:

```bash
# Use a NEW directory. Do not overwrite existing evidence.
mkdir -p tmp/dictionary-runtime-repro
cp -R scripts/experiments/dictionary-runtime/. tmp/dictionary-runtime-repro/
```

The commands below assume that workspace. Keep successful and failed receipts;
commands refuse to overwrite a result with the same label.

## Electron

Use Node 24+ and Python 3.11+. `fetch-electron.py` downloads the official release,
checks `SHASUMS256.txt`, and extracts it into the ignored workspace. It does not
change application dependencies or the lockfile.

```bash
python tmp/dictionary-runtime-repro/fetch-electron.py
node tmp/dictionary-runtime-repro/run-electron.mjs none network
node tmp/dictionary-runtime-repro/run-electron.mjs origin network
node tmp/dictionary-runtime-repro/run-electron.mjs empty network
node tmp/dictionary-runtime-repro/run-electron.mjs empty final
node tmp/dictionary-runtime-repro/run-electron.mjs empty lifecycle-destroy
node tmp/dictionary-runtime-repro/run-electron.mjs empty lifecycle-terminate
```

The launcher copies the verified `electron.exe` to a probe-specific executable
name and installs a tiny `resources/app` entry point; this permits a direct
`app.isPackaged === true` test without Playwright's bootstrap. It is **not the
product's package or installer**. The binary is otherwise unmodified. No experimental
feature switch is supplied. `ELECTRON_RUN_AS_NODE` is removed from the child env.

If a download is interrupted, preserve the error and resume the **owned** ZIP with
`curl -fL -C -`; `fetch-electron.py` must still verify the official checksum before
execution. Do not execute an unchecked partial download. A checksum mismatch is a
failure, not permission to skip verification.

Each run records JSON evidence, process stdout/stderr and an ownership/profile
cleanup receipt. An optional fourth argument adds a distinct run suffix after a
harness repair. A header-off run must produce positive listener traffic; otherwise
zero traffic in a policy-on run is inconclusive. Inspect local behavior and every
unexpected console error as well as byte counts. Expected worker CSP violations
are part of this hostile fixture.

## Android

Use the repository's Gradle wrapper, JDK 17, installed Android SDK 36/build-tools
36.1.0 and an explicitly selected device. SDK environment variables must already
be configured. Do not change project/global toolchain settings for this probe.

```bash
export ANDROID_SERIAL='<your selected device serial>'
# First bring the existing com.lumoralingo.practice/.MainActivity to the foreground.
# Install records that state; cleanup only restores that known main application.
apps/mobile/android/gradlew -p tmp/dictionary-runtime-repro/android \
  :app:assembleDebug --no-daemon --console=plain
python tmp/dictionary-runtime-repro/android-runner.py install

# Arguments: mode, response header 0/1, blockNetworkLoads 0/1.
python tmp/dictionary-runtime-repro/android-runner.py ws 1 1
python tmp/dictionary-runtime-repro/android-runner.py ws 0 1
python tmp/dictionary-runtime-repro/android-runner.py ws-other 1 1
python tmp/dictionary-runtime-repro/android-runner.py ws-other 0 1
python tmp/dictionary-runtime-repro/android-runner.py rtc 1 1
python tmp/dictionary-runtime-repro/android-runner.py rtc 0 1
python tmp/dictionary-runtime-repro/android-runner.py webtransport 1 1
python tmp/dictionary-runtime-repro/android-runner.py preconnect 1 1
python tmp/dictionary-runtime-repro/android-runner.py ws 1 1 --empty
python tmp/dictionary-runtime-repro/android-runner.py lifecycle-destroy 1 1
python tmp/dictionary-runtime-repro/android-runner.py lifecycle-terminate 1 1

python tmp/dictionary-runtime-repro/cleanup.py
```

The runner force-stops **only its owned fresh probe** between variants. It creates
no ADB reverse/forward mapping and reads only its own private diagnostic file.
`--empty` changes the allowlist from `(response-origin)` to `()`;
`--tag=<distinct-label>` preserves failed evidence when rerunning a repaired host.

The Android `response-origin` candidate is expected to **fail confinement**:
WSS/WebTransport/preconnect can target the allowed origin. The empty-policy case
is expected to **fail compatibility**: local script/fetch dependencies are blocked.
Exit code zero means the diagnostic completed, not that its configuration passed.

`cleanup.py` verifies the installed APK hash before uninstalling this owned
package and checks owned Electron profiles are gone. It restores the recorded
known main app but never clears its data. If the ownership checks fail, stop and
inspect; do not use blanket package/process/profile deletion as recovery.

## Android actual-popup templates

`android-popup/PopupSpikePackage.java` and `PopupSpikeService.java` are a later,
minimal denied-process/surface spike, **not** the standalone runner above and not
a production native module. Its [implementation checkpoint](../../../docs/plans/linked-dictionary-runtime-implementation.md)
records the actual build, physical popup outcomes, failures and cleanup.

The measured integration temporarily copied these templates into ignored generated
Android sources, registered the ReactPackage and private service, denied INTERNET
for `:dictionary_popup_probe`, and skipped RN/Expo bootstrap in that process. A
test-only Metro resolver substituted the native body inside the unchanged production
`DictionaryModal`; synthetic source tabs and local content avoided catalog changes.
There is deliberately no automatic patch/install script in this source directory.

Reproduction requires a dedicated test identity, source/harness backups and hashes,
compiled-manifest and signer verification, a saved installed APK, and in-place
restoration. Never run the standalone runner's uninstall cleanup against an existing
LumoraLingo package. Preserve app data and stop only verified owned processes.

The spike passed basic input, local loading, socket-denial probes and trusted hang
closure. It **failed** text selection, background/surface recreation and parent death
while the remote UI thread was hung. Audio survived the last case until explicit
owned-host cleanup. It has no independent parent-death guard. TalkBack and rotation
are unqualified. The synthetic `SPIKE:hang-host` console hook deliberately blocks the
native UI thread; it is not a production publisher bridge. Do not copy these
lifecycle mechanics into the complete adapter unchanged.

## Remaining work

These probes inform platform selection; they do not replace production-adapter
qualification. The Android failures above, final Desktop popup/installer, renderer
sharing, DNS/alternate transports, source admission, stale cache authority,
account/background retirement, real assets/audio, accessibility and the
supported-version matrix remain separate gates.
