# Linked dictionaries — native proof and experimental hosts

The shared Rust reader includes a P0 CLI/standalone Android SAF/JNI proof,
Electron/Expo host integration, and an Apple C ABI/static-library adapter. Experimental catalog, progressive lookup,
inert presentation and existing-popup/settings code is implemented, but
**Android, iOS 18.4+, and non-MAS Desktop availability is default-on in
supporting native builds; no target is release-qualified**. Explicit opt-outs and engine/platform admission still apply. The
contracts and harness commands below describe P0; they are not evidence that
production-module or packaged-host acceptance passed.

Current implementation, gates and blockers are recorded in the
[continuation evidence](../../../docs/plans/2026-10-09-linked-local-dictionaries-continuation.md).
Desktop uses the upstream source-bound persistent index and disposable native
host; Android uses READ-only SAF/JNI and a dedicated restricted WebView. The
actual Electron baseline gates pass after bootstrap correction. The real
Reading popup journey and Android DevLauncher project loading remain blocked;
no physical production-module image/audio or packaged Mac acceptance is claimed.

This client-only path does not change Python's artifact-first dictionary runtime, V2 APIs, or compiled-artifact policy. No server, account token, SQLite conversion, full-file copy, or definition/resource extraction is needed.

## Contracts

- Host opens original MDX/MDD files read-only. Rust consumes owned files; Android explicitly duplicates borrowed PFDs, closes only its duplicates, and performs positional container reads. The bounded companion CSS read is exclusively owned/serialized; its shared cursor is not promised to be preserved.
- Android uses the real `ACTION_OPEN_DOCUMENT_TREE` picker, only persists READ, opens `content://` through `ContentResolver("r")`, and currently admits only the system external-storage provider.
- Unknown/non-regular/non-seekable inputs or unreliable lengths fail explicitly. No `rw`, all-files permission, guessed path, download or copy fallback.
- Open parses metadata only. Lookup preserves original case, physical duplicate identity and bounded pages. Bodies/resources load only when requested.
- Same-dictionary redirects detect cycles and stop after 16 hops. Header StyleSheet triplets have bounded substitution. Returned text remains **untrusted**.
- Wire checksums are verified for data actually read. Opening metadata is not full-file validation.
- The harness has no Internet/storage permission or WebView. It displays text, a bounded decoded image, and on-demand local native audio. A single bounded temporary audio file is permitted. It never executes dictionary HTML/scripts.
- There is one worker/job and at most one MDX and one MDD reader. Cancellation also fences UI publication after native completion.
- The historical P0 proof creates no durable index and retains a 1,000,000-row / 32 MiB in-memory locator. Current hosts admit up to 10,000,000 MDX keys and use the source-bound persistent index for larger dictionaries; unindexed lookup above the locator ceiling still fails explicitly rather than allocating a larger locator.
- P0 folder pairing is intentionally one direct-child MDX/MDD pair and a selected companion CSS. It is not the production recursive catalog/multipart mapping.
- CLI paths are trusted operator inputs, **not a renderer bridge contract**. Production must expose opaque source/presentation IDs and generation-bound capabilities.
- P0 does not establish existing-source replacement, catalog reconciliation, inert HTML/CSS hosts, source composition/privacy or actual-popup acceptance. The P1–P4 implementation and separate, incomplete acceptance evidence are linked above.

## Admitted P0 format/limits (not release qualification)

Host admission: MDict v2, MDX UTF-8/UTF-16LE; MDD UTF-16LE keys and opaque resources; raw/zlib/LZO blocks; encryption flags 0/`No` and ordinary flag-2 key-info encoding. Protected flags 1/3, v1 and other encodings are explicitly unsupported by this wrapper even when upstream can parse some variants.

| Bound                                      | MDX                     | MDD    |
| ------------------------------------------ | ----------------------- | ------ |
| Parser working-memory accounting per open  | 64 MiB                  | 48 MiB |
| Locator                                    | 1,000,000 rows / 32 MiB | Same   |
| Decoded block                              | 4 MiB                   | 16 MiB |
| Compressed block                           | 16 MiB                  | 16 MiB |
| Materialized document/resource             | 2 MiB                   | 8 MiB  |
| Header / key-index / record-index metadata | 1 / 8 / 8 MiB           | Same   |

Other limits: 100,000 entries per key block, 8 MiB retained block metadata, 8 results/page, 8,192 UTF-8 query bytes, 1,024 UTF-8 resource-path bytes, 256 KiB companion, 16 queries/proof, 128 direct child entries (including directories), and 4 million image pixels (dimensions at most 4,096). The query budget is internal transport capacity; standalone lookup still enforces its separate raw 2,000-Unicode-scalar bound. Resource-path and parser-memory limits are unchanged. These are finite rejection ceilings, not preallocation targets. Parser accounting excludes returned caller buffers, allocator capacity and platform runtime; actual process peak RSS is reported separately. No total-process-memory claim follows from these counters.

## Current host index budgets

Source admission is at most **10,000,000 MDX keys**. The native index file is
bounded to **512 MiB per source**, with a **4 GiB conservative scratch estimate**.
Desktop and Android catalog restore/build paths allow **2 GiB of active indexes
combined**. These are disk ceilings, not allocations: external sorting retains
its **8 MiB build-memory budget**, parser working-memory bounds are unchanged,
and large-source lookups require a persistent index. Actual corpus qualification
is separate from these admission ceilings; ten million keys is not a claim that
every such source fits all byte, metadata and time budgets.

## Apple host

The Expo iOS adapter uses the same descriptor command executor as Android JNI.
`include/MdictReader.h` exposes bounded job begin/cancel/finish, command/Speex
execution, and explicitly owned response buffers. The native caller retains its
read-only descriptor and security-scoped access until execution returns; Rust
closes only its duplicate. Every C response is released exactly once.

Build/install/test instructions and provider boundaries are in the
[Expo module README](../../../apps/mobile/modules/local-dictionaries/README.md).
The source-hashed build produces ARM64 device and ARM64 simulator static-library
slices; no publisher content or platform-generated binaries are checked in.

## Speex pronunciation

Scoped `.spx` resources are decoded **on demand** to 16-bit PCM/WAVE by unmodified
libspeex 1.2.1 and the CRC-checking `ogg` crate. Android invokes the existing JNI
library; iOS invokes the shared C ABI; Desktop invokes its disposable native helper. No original is rewritten
and no whole-archive conversion, server, FFmpeg or system codec is required.
NB/WB/UWB (8/16/32 kHz), mono and intensity stereo are admitted. A clip is bounded
to 8 MiB encoded input, 64 KiB per packet and 30 seconds of decoded output; state
is local to a cancellable job. Invalid/truncated/multiplexed/chained audio fails
explicitly. Optional audio failures leave readable definitions usable on Android.

The native helper's trusted-host-only `decode-speex` command takes a byte count in
its JSON line followed by exactly that many raw stdin bytes. Scoped resource
resolution happens before this call. The response retains the existing bounded
JSON-plus-binary protocol. No new renderer filesystem capability is introduced.
See [vendored codec provenance](vendor/speex/README.noquitlingo.md).

## Focused verification

From repository root, Rust 1.98.1:

```powershell
cargo test --locked --manifest-path packages/native/mdict-reader/Cargo.toml --workspace --all-targets
cargo clippy --locked --manifest-path packages/native/mdict-reader/Cargo.toml --all-targets -- -D warnings
cargo fmt --manifest-path packages/native/mdict-reader/Cargo.toml --package noquitlingo-mdict-reader --check
```

Synthetic fixtures are authored in `tests/`, including an independent LZO v2 writer. They test raw/zlib/UTF-8/UTF-16LE, exact `A/a`/`US/us`, duplicates, redirects, StyleSheet, checksum/corruption, bounded materialization, cancellation, handle ownership and no source writes. Upstream's three pre-existing private-corpus tests remain explicitly ignored; real compatibility is tested separately, not misrepresented as CI coverage.

### Windows

```powershell
./packages/native/mdict-reader/scripts/prove_desktop.ps1
# Or use an explicitly granted operator folder (must directly contain one MDX):
./packages/native/mdict-reader/scripts/prove_desktop.ps1 -DictionaryRoot "<DICTIONARY_ROOT>" -Word apple -ImageKey "img/apple.jpg" -AudioKey "hwd/bre/6/brelasdeapple.mp3"
```

The no-argument script shows a real Windows folder picker; the native helper is a separate process, not an Electron main-thread decoder. It reports metadata-only open I/O, cold/warm lookup, record reads, memory and resource SHA-256. `--save-media` is an optional test helper output to an **existing derived directory outside the original tree**, never an archive extraction.

### Physical Android (arm64)

Needs JDK 17, SDK 36, NDK 27+, Rust Android target, and an authorized USB device:

```powershell
rustup target add aarch64-linux-android
python packages/native/mdict-reader/scripts/build_android.py --install
adb shell am start -n com.noquitlingo.mdictp0/.MainActivity
```

Provision permitted test files yourself into a local Documents/Download subfolder outside app storage. Developer `adb push` is **test setup**, not app import/copy behavior. Keep licensed files and diagnostic HTML/images out of Git.

Use **Link local folder** and Android's actual system picker. No shell-injected grant is accepted by the test flow. Read the originals, choose scoped image/audio keys, and play the local audio. Then:

```powershell
python packages/native/mdict-reader/scripts/android_acceptance.py --serial "<ADB_SERIAL>" --output tmp/mdict-p0-evaluation/android-offline --reboot-offline
```

**Do not run reboot options when the operator prohibits reboot.** This session's
Mac continuation explicitly prohibits it; production-module reboot persistence
stays unverified, regardless of earlier P0 evidence.

This explicitly reboots, disables Wi-Fi/mobile data, tests the restored read-only grant and previously unseen default `banana` resources, rejects a native non-seekable pipe, and checks cancellation. Original radio settings are persisted before reboot and restored in `finally`; if USB does not return, reconnect/unlock and restore manually. `--after-reboot-offline` resumes after a **documented previous reboot** without another reboot; it cannot prove a reboot by itself. Use different `--word/--image/--audio` arguments for other corpora.

The harness is `com.noquitlingo.mdictp0`, separate from the installed NoQuitLingo app. SDK/generated JNI libraries/build products are ignored. This is not an EAS preview app, production Expo module or packaged desktop release.

See [dependency gate](VENDORED.md), [P0 evidence](../../../docs/plans/2026-10-08-linked-local-dictionaries-p0.md), [active implementation plan](../../../docs/plans/linked-local-dictionaries.md), and [Mac continuation handoff](../../../docs/plans/2026-10-08-linked-local-dictionaries-mac-handoff.md).
