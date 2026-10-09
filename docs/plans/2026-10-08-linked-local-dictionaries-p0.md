# Linked local dictionaries — P0 evidence and decision

**Decision:** the no-copy reader boundary passes on Windows and the physical Android device, within the limits below. A subsequent Apple Silicon Mac handoff also passes the native reader gates and selected original-file proof; see the follow-up below. Proceed to P1 with the pinned engine; keep oversized sources explicitly unavailable until bounded persistent-index integration is qualified. **This is not a completed production dictionary feature or qualification of every desktop target.**

Implementation: [`packages/native/mdict-reader`](../../packages/native/mdict-reader/README.md). Dependency provenance and patch boundaries: [VENDORED.md](../../packages/native/mdict-reader/VENDORED.md).

## Delivered scope

- Shared Rust wrapper around exactly `mdictlib 0.2.8`, with its published parser/tests retained, an owned-file constructor, read counters, and cooperative cancellation. Container decoding is not reimplemented per platform.
- Windows release CLI in a separate process, plus a PowerShell folder-picker/operator entry point. Testing used an explicitly selected dictionary directory, not Electron renderer IPC.
- Separate Android SAF/JNI test APK, `com.lumoralingo.mdictp0`. It uses the actual system tree picker, persists only READ, opens `content://` descriptors with `ContentResolver("r")`, and reads Rust-owned duplicates positionally. It does not guess paths or import files into app storage.
- Finite parser/materialization limits; original-case lookup, duplicate pagination, same-dictionary redirects, header StyleSheet substitutions, scoped MDD retrieval, and bounded companion reads.
- Synthetic fixtures, build/acceptance scripts, retained Rust dependency notices, and a Windows/Linux/macOS synthetic CI workflow. **The workflow has not run on GitHub.**

The main Expo/Electron applications, shared lookup composition, Python compiler, V2 contracts, backend, accounts, and existing popups were not changed. The APK displays an inert text diagnostic and native image/audio, **not rendered dictionary HTML**. Sanitization, themed viewers and production bindings remain later work. The initial qualification below was performed on Windows/Android. The later Mac transfer and validation are recorded separately; Ubuntu and packaged production-client qualification remain pending.

## Dependency and format gate

The crates.io archive SHA-256 is `057225d3100242fb962d93c8c4a4967b07a8bc1903f33850792edf9c95eedf65`; `Cargo.lock` pins transitive versions. `mdictlib` and pure-Rust `lzokay 2.0.1` are MIT. `miniz_oxide 0.9.1` declares MIT OR Zlib OR Apache-2.0; `encoding_rs 0.8.42` declares (Apache-2.0 OR MIT) AND BSD-3-Clause. No GPL system LZO library is linked.

The technical Windows/Android normal/build Rust dependency review found no mandatory copyleft or unknown third-party license. Notices for 56 conservatively included packages are retained in `THIRD_PARTY_NOTICES.md` and verified inside the APK, including WHATWG/Unicode notices. Published `cesu8` and `jni-sys-macros` archives omit standalone license files; their published attribution and declared Apache-2.0 terms are retained explicitly. This is **not legal clearance for user dictionaries or a complete production APK/shipping SBOM**. The first-party wrapper follows repository licensing.

| Format             | P0 admission and evidence                                                                                                                                                                                       |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wire version       | v2 only; real selected pair reports 2.0. v1 is not admitted by the wrapper.                                                                                                                                     |
| MDX encoding       | UTF-8 and UTF-16LE; both covered by host synthetic fixtures. Real corpus smoke uses UTF-8.                                                                                                                      |
| MDD                | UTF-16LE keys, opaque resource bytes; selected original MDD tested on both platforms.                                                                                                                           |
| Compression        | Raw/zlib fixtures and a hand-authored LZO v2 envelope fixture using the pinned codec. Real device proof uses the selected zlib corpus, not a physical-device qualification of every codec/encoding combination. |
| Encryption flags   | Unprotected 0/`No` and ordinary flag-2 key-info encoding; selected pair uses flag 2. Protected flags 1/3 are not admitted. No protection bypass.                                                                |
| Unsupported access | Actual Android pipe rejected; only the system external-storage documents provider is admitted. Arbitrary cloud/virtual providers are not qualified.                                                             |

Integrity checks cover bytes actually read. Metadata-only open is not full-file validation. Malformed/truncated input, checksum errors, excess allocations and cancellation produce explicit errors rather than copying, truncating documents, treating a failed body as a miss, or falling back to a server.

## Real Windows/Android evidence

Environment: Windows x86-64, Rust 1.98.1; physical Android 16/API 36 arm64, JDK 17, SDK 36, NDK 27.1, AGP 9.2.1 and Gradle 9.4.1. The final debug APK is 3,212,860 bytes; its JNI ELF LOAD segments have 16 KiB alignment and APK `zipalign -c -P 16` passes. Its packaged manifest has no Internet, storage or all-files permission.

The selected private LDOCE pair contains:

| Original      |         Bytes |    Keys |
| ------------- | ------------: | ------: |
| MDX           |   175,656,956 | 265,545 |
| MDD           | 1,298,293,542 | 182,433 |
| Companion CSS |        12,034 |       — |

Developer `adb push` provisioned the three originals into a dedicated shared-storage test folder **outside app storage**. This was test setup, not an application import/copy fallback. The actual picker then granted access; no shell-injected grant was used.

### Reboot and offline qualification

The original automation encountered ActivityManager readiness after boot, then USB loss during a subsequent reboot. These failures are retained, not reported as an uninterrupted pass. The user reconnected/unlocked the phone; original radio settings were restored before continuing. Qualification resumed after that **documented actual reboot**, without rebooting again.

- Persisted READ-only access survived reboot, force-stop/cold launch, and the final in-place APK update. The permission receipt shows persisted mode `0x1`.
- With Wi-Fi/mobile data both disabled, the first resumed test queried previously unqueried `banana` and its resources. The **final rebuilt binary** then queried previously unqueried `pear`, `img/pears.jpg`, and `hwd/bre/8/pair_v0205.mp3` offline.
- `pear` is a raw-exact match at physical ordinal `166628` on both platforms. There is no durable query cache used to answer it.
- Android displayed the pear image; Windows GDI+ decoded the delivered image as 400×400 JPEG. Android MediaPlayer and Windows native WinMM playback both reported actual playback, with a 758 ms pronunciation resource.
- The native non-seekable pipe returned `unsupported`. Actual cancellation returned `cancelled`, with no late resource publication.
- Original Android MDX/MDD descriptor offsets stayed at 7 and original PFDs remained valid after Rust duplicates were dropped. No MDX/MDD/CSS descriptors remained open after worker completion/cancellation. The bounded companion CSS read uses exclusive host ownership/serialization, not an original-cursor-preservation contract.
- Wi-Fi/mobile data were restored to their original `1`/`0` settings; restoration receipts have no errors.

`--after-reboot-offline` is a recovery mode, **not independent proof that a reboot happened**. The retained earlier reboot/reconnection receipts establish that boundary.

### On-demand I/O and memory

Final `pear` observations are identical for source read counts/bytes on both platforms:

| Operation                                         | Positional reads | Input bytes | Record-block reads |
| ------------------------------------------------- | ---------------: | ----------: | -----------------: |
| MDX metadata open                                 |                6 |     304,415 |                  0 |
| MDD metadata open, delta                          |                6 |     374,143 |                  0 |
| Complete MDX/MDD proof, including requested media |              929 |   4,462,389 |                  3 |

The three requested compressed record-block reads total 115,467 bytes. Companion CSS is separately counted at 12,034 bytes. Counters measure successful application input reads, not distinct source bytes or all operator verification activity. The shared `largest_read` counter is a lifetime maximum. Full-file integrity hashing below is an explicit test operation, not registration/lookup behavior.

| Observation                         |   Windows helper |   Android process |
| ----------------------------------- | ---------------: | ----------------: |
| Cold-reader MDX lookup + document   |       350.911 ms |        181.979 ms |
| Same-reader repeat                  |         0.174 ms |          0.039 ms |
| Lifetime peak RSS sampled by reader | 20,742,144 bytes | 211,218,432 bytes |

Repeat lookup added **zero input reads**. Cold means a new reader, not a controlled cold OS page-cache benchmark. These are individual diagnostic observations, not latency guarantees. RSS is sampled inside the native proof before subsequent media rendering, not as a complete end-to-end peak measurement. Android RSS includes the JVM/platform/UI; it cannot be equated to the parser budget. Accounted parser peaks were 7,161,177 bytes for MDX and 8,205,470 bytes for MDD.

After media delivery, Android allocated about 36 KiB across `files`, `cache`, and `shared_prefs`, containing bounded diagnostics, the tree preference and one 3,030-byte audio file. APK/system directories are excluded. There is no copied MDX/MDD, bulk resource extraction or sidecar index. Windows test outputs contain only requested individual resources outside the source tree.

### Byte identity

Full original-file SHA-256 digests match before/after on Windows and Android:

| Original | SHA-256                                                            |
| -------- | ------------------------------------------------------------------ |
| MDX      | `d5c77423436f08bdd6e275bc5f25b4fac0a1f2c3f74193295c19360e103f287d` |
| MDD      | `6d4a00cd21df667f4e3dc4164d1b37ea063fbb011fbbe80e54b69009b64a4113` |
| CSS      | `6bdbdb04f1f6c8a5656738c952d965fac9fafcb4f56cc673f38e79dfd4bd8575` |

Delivered resources also match across platforms:

| Resource                   |  Bytes | SHA-256                                                            |
| -------------------------- | -----: | ------------------------------------------------------------------ |
| `img/pears.jpg`            | 14,905 | `4d57b7288e9472bc809127b0e95cf65b757cb3962bda7b123a53a6c0a2eba29a` |
| `hwd/bre/8/pair_v0205.mp3` |  3,030 | `a6a5afd322f6fbec22b546c6dfa694e66ada2b013818bf42d34b55d12a552574` |
| Selected companion CSS     | 12,034 | `6bdbdb04f1f6c8a5656738c952d965fac9fafcb4f56cc673f38e79dfd4bd8575` |

Private corpus files, definitions, media, screenshots and detailed receipts remain outside Git under the test corpus and ignored `tmp/mdict-p0-evaluation/`. Key receipts: `final-cross-platform-summary.json`, `final-source-integrity.json`, `final-packaging.json`, `android-final-binary/`, and `final-gates/`.

## Finite limits and remaining gates

The [reader README](../../packages/native/mdict-reader/README.md#qualified-formatlimits) records the committed limits: MDX/MDD parser accounting 64/48 MiB, locators 1,000,000 rows/32 MiB, decoded blocks 4/16 MiB, compressed blocks 16 MiB, decoded UTF-8 documents 2 MiB, resources 8 MiB, companions 256 KiB, and bounded pages/jobs/image dimensions/enumeration. Accounting excludes caller buffers and allocator/platform overhead. Cancellation is cooperative between bounded reads/codecs and before/after sorting, not arbitrary preemption inside a codec/sort.

Windows six-query smoke across all 16 private MDXs completed for 15 sources. TLD's **4,362,467 rows exceed the locator limit** and fail explicitly; it is not a usable P0 source. This is limited smoke coverage, not exhaustive entry validation or validation of all 26 private MDD archives.

P1 should use upstream `build_key_index`/`open_key_index` and indexed lookup rather than duplicating index machinery or raising limits silently. Upstream exposes bounded sort memory without initializing the global locator, but **this spike has not built, published or qualified a TLD index**. Add source-bound staging, cancellation, disk budgets, atomic publication and real large-source qualification before admitting it.

Other outstanding work:

- Production Expo module and Electron worker/IPC packaging; packaged macOS/Windows/Linux qualification and other shipped architectures. The later Mac native helper proof is not production Electron acceptance.
- Recursive catalog, multiple dictionaries/multipart MDD pairing, identity/replacement, permission revocation, reconnect/unlink and atomic indexes.
- Shared typed document/source composition, original-case popup routing, local-only/empty-selection privacy and account lifecycle.
- Maintained HTML/CSS sanitization, scoped resource-capability hosts, themed existing popups and security/UX acceptance. No raw publisher HTML may be mounted from this spike.

## Verification commands and results

All commands were change-scoped; no backend, broad application suite or production deployment was needed for the isolated spike.

```powershell
cargo test --locked --manifest-path packages/native/mdict-reader/Cargo.toml --workspace --all-targets
cargo clippy --locked --manifest-path packages/native/mdict-reader/Cargo.toml --all-targets -- -D warnings
cargo clippy --locked --manifest-path packages/native/mdict-reader/Cargo.toml --target aarch64-linux-android --lib -- -D warnings
cargo fmt --manifest-path packages/native/mdict-reader/Cargo.toml --package lumoralingo-mdict-reader --check
uv run --no-sync ruff check packages/native/mdict-reader/scripts/
python packages/native/mdict-reader/scripts/build_android.py
```

Results: **284 tests passed, 0 failed**, comprising 15 wrapper and 269 upstream tests. Three pre-existing upstream private-corpus tests remain explicitly ignored, not claimed as verified coverage. Both Clippy targets, wrapper formatting, scoped Ruff and APK build passed. Fixtures cover ownership, cancellation, exact case/duplicates/redirects, raw/zlib/LZO envelopes, UTF-8/UTF-16, StyleSheet, corruption/checksums and oversized records/resources, including UTF-16-to-UTF-8 expansion.

The final physical-device acceptance used:

```powershell
python packages/native/mdict-reader/scripts/android_acceptance.py --serial "<ADB_SERIAL>" --output tmp/mdict-p0-evaluation/android-final-binary --after-reboot-offline --word pear --image img/pears.jpg --audio hwd/bre/8/pair_v0205.mp3
```

Prettier and whitespace checks cover authored documentation/workflow, without rewriting upstream vendor/legal text. Unrelated existing web ReadingMode edits and concurrent repository changes were left untouched. The original Windows/Android snapshot was uncommitted; the subsequent Mac handoff leaves this isolated P0 uncommitted on the feature branch based on official `dev`. PR creation and branch publication are deferred at the user's request.

## Mac transfer and follow-up

The P0 sources and only the approved LDOCE MDX/MDD/CSS originals were transferred to `operator@mac-dev.example`, on `feat/linked-local-dictionaries` based on official `dev` at `d19c34b`. Every transferred file was hash-verified; no unrelated Windows commits, credentials or signing keys were included.

- Apple Silicon/macOS native tests: **285 passed**, comprising 15 wrapper and 270 upstream tests; 0 failed and the same three upstream private-corpus tests explicitly ignored. Both host/Android-target Clippy gates, wrapper formatting and scoped Ruff passed.
- The Mac release helper retrieved `pear` and the same selected resources from the originals. Physical ordinal, page content, asset digests and I/O counters match the Windows/Android proof. Source hashes remain unchanged. Fresh-reader lookup was 142.873 ms and repeat lookup 0.012 ms, with zero extra input reads; these are individual observations, not an OS-cold benchmark or latency guarantee. Mac RSS was not measured.
- Mac Android cross-build, 16 KiB ELF LOAD alignment and APK zip alignment passed. The Mac-built APK was **not installed** over the differently signed existing test app.
- Baseline Electron runtime acquisition and Desktop build passed after restoring missing executable permissions on six existing dependency bin targets; no tracked application change was needed. This is build readiness, not GUI/packaged-feature acceptance.
- A loopback-only SSH ADB relay reaches the existing Windows-attached phone. No new picker/offline/reboot acceptance was performed during the transfer; the original physical-device evidence above remains the qualified run.

See [Mac continuation handoff](2026-10-08-linked-local-dictionaries-mac-handoff.md) for environment commands, private receipt locations, relay ownership and the P1–P5 remaining gates. Licensed originals, generated builds and raw receipts stay outside Git.
