# Linked local dictionaries — Mac continuation handoff

**Scope:** P0 transferred and development environment prepared. P1–P5 are not implemented. Continue from the [active plan](linked-local-dictionaries.md); the [P0 evidence](2026-10-08-linked-local-dictionaries-p0.md) records the bounded reader and actual qualification limits.

## Checkout and startup

- Host: `ssh operator@mac-dev.example`.
- Checkout: `/Users/operator/Documents/Github/side-project/lumoralingo`.
- Branch: `feat/linked-local-dictionaries`, created from official `dev` at `d19c34bfc4b247968222a8abb227674576700a6c`.
- Only the P0 files and continuation documentation were transferred. Unrelated unpublished Windows commits are not included. Preserve any later concurrent changes; do not reset the Windows checkout.
- **Publication deferred by user request:** no commit, branch push or PR was performed during this transfer. The transferred work is currently uncommitted. The next Mac coding agent is to implement P1–P5 and make local commits on this feature branch; do not push, create a PR, merge or deploy.

Every fresh SSH shell needs the host-local environment:

```sh
. "$HOME/.local/share/lumoralingo/linked-dictionaries/env.sh"
cd /Users/operator/Documents/Github/side-project/lumoralingo
```

The host-local environment file supplies Homebrew/toolchain paths, JDK/SDK locations, pinned Rust, an isolated Python environment and the ADB relay socket. It does not contain credentials. No global shell profile or default Rust toolchain was replaced. The existing root `.venv` and `.env` were preserved.

Prepared versions:

| Tool                 | Version / location                                                                      |
| -------------------- | --------------------------------------------------------------------------------------- |
| Host                 | Apple Silicon arm64, macOS 26.6.1                                                       |
| Node / project pnpm  | 26.7.0 / 11.0.9                                                                         |
| uv / isolated Python | 0.12.3 / 3.13.15                                                                        |
| Python environment   | `$HOME/.local/share/lumoralingo/linked-dictionaries/python-env`                         |
| Python SQLite        | 3.53.1; actual runtime version, not inferred from Python                                |
| Rust                 | 1.98.1, Clippy/rustfmt and `aarch64-linux-android` installed                            |
| JDK                  | Homebrew OpenJDK 17.0.20.1                                                              |
| Android SDK          | `$HOME/Library/Android/sdk`                                                             |
| Android components   | platform 36, build-tools 36.1.0, NDK 27.1.12297006, CMake 3.22.1, platform-tools 37.0.1 |

`pnpm install --frozen-lockfile` and `uv sync --frozen --python 3.13` succeeded. Use the environment above when running subsequent `uv` commands; otherwise they may target the pre-existing root `.venv`. Optional backend extras were not enabled. Full backend startup and Desktop sidecar/release packaging are not established by this preparation.

Baseline Desktop prerequisites passed:

```sh
pnpm --filter @lumoralingo/desktop desktop:runtime:ensure
pnpm --filter @lumoralingo/desktop build
```

The first Desktop build exposed missing executable bits on dependency bin targets. Six existing targets were repaired inside ignored `node_modules` only, after verifying their resolved paths remained there. No application source or shared cache was modified. At handoff, the data volume had approximately 17 GiB free; monitor space before additional corpora, native builds or sidecar packaging. No unrelated user data was deleted.

## Approved corpus, outside Git

Only the approved LDOCE MDX/MDD/CSS originals were transferred to:

```text
/Users/operator/Documents/LumoraMdictP0/LDOCE6_P0
```

The directory contains `LDOCE6++ En-Cn V2-19.mdx`, the same-stem `.mdd`, and `ldoce6ec.css`. Their lengths are 175,656,956, 1,298,293,542 and 12,034 bytes respectively. SHA-256 matches the original Windows/Android evidence before and after the Mac proof. Keep licensed files, raw definitions/media and diagnostic receipts out of Git.

The complete Windows corpus was **not** transferred. TLD is not on the Mac and its 4,362,467 keys exceed the current 1,000,000-row locator ceiling. It must remain explicitly unavailable until P1 qualifies the existing upstream bounded persistent-index path. Obtain approval for any additional corpus transfer rather than copying the full collection.

## Validation receipts

On the Mac, all five scoped gates passed:

```sh
cargo test --locked --manifest-path packages/native/mdict-reader/Cargo.toml --workspace --all-targets
cargo clippy --locked --manifest-path packages/native/mdict-reader/Cargo.toml --all-targets -- -D warnings
cargo clippy --locked --manifest-path packages/native/mdict-reader/Cargo.toml --target aarch64-linux-android --lib -- -D warnings
cargo fmt --manifest-path packages/native/mdict-reader/Cargo.toml --package lumoralingo-mdict-reader --check
uv run --no-sync ruff check packages/native/mdict-reader/scripts/
```

Actual Mac tests: **285 passed** (15 wrapper + 270 upstream), 0 failed, 3 pre-existing private-corpus tests ignored. Windows has one fewer platform-specific upstream test: its final P0 count was 284. Ignored tests are not real-corpus coverage.

The Mac release `mdict-proof` helper queried `pear`, `img/pears.jpg` and `hwd/bre/8/pair_v0205.mp3` from the originals. Exact record ordinal, page and resource digests, and all input counters match the previous Windows/Android proof. Fresh-reader lookup was 142.873 ms, repeat 0.012 ms with no extra input reads; these are individual observations, not controlled OS-cold benchmarks. Mac RSS was not measured.

The Android cross-build also passed:

```sh
uv run --no-sync python packages/native/mdict-reader/scripts/build_android.py
```

The generated arm64 APK passed 16 KiB ELF LOAD alignment and APK zip alignment checks. **Do not add `--install` merely to repeat this build.** The Mac debug signer differs from the Windows-signed P0 app already installed on the phone. No signing key was transferred; no Mac APK was installed, app uninstalled or app data cleared. Future device builds need an approved matching-signer update path or a separately identified development package, not a destructive workaround.

Private, ignored receipts in the Mac checkout:

- `tmp/mdict-p0-mac-handoff/mac-gates/`: test/lint/format logs.
- `tmp/mdict-p0-mac-handoff/mac-reader-summary.json` and `mac-real-reader.json`: selected original-file proof.
- `tmp/mdict-p0-mac-handoff/mac-android-build.log`: cross-build and alignment.
- `tmp/mdict-p0-mac-handoff/desktop-build.log` and `bin-permissions-repair.json`: Desktop prerequisite and scoped permission repair.
- `tmp/mdict-p0-mac-handoff/adb-relay.json`: relay ownership and verified loopback listener.
- `tmp/mdict-p0-evaluation/`: transferred Windows/Android P0 receipts, including original-byte integrity and the actual persisted-grant/reboot/offline run.

Mac helper/build tests do not establish production Electron GUI acceptance, production Expo-module acceptance, Linux qualification or full release security. The P0 app still displays inert diagnostic text, not sanitized HTML. No additional phone reboot, picker flow or offline qualification was performed during this transfer.

## Phone access through the Windows relay

The phone remains connected to Windows, serial `8fc6a211` (RMX3478, Android 16/API 36). The prepared shell exports:

```sh
export ADB_SERVER_SOCKET="tcp:127.0.0.1:5038"
adb -s 8fc6a211 get-state
```

The relay was verified to bind **only Mac loopback** at `127.0.0.1:5038`, forwarding the existing Windows ADB server on `127.0.0.1:5037`. Keep Windows awake, its ADB server running, and this SSH connection alive. Do not restart/kill the shared Windows ADB server or change another agent's device state.

The owned Windows relay process at setup was PID `23024`; its exact command and logs are in the ignored receipt. Reconnect from Windows only when the old owned relay is gone and Mac port 5038 is free:

```sh
ssh -o BatchMode=yes -o ExitOnForwardFailure=yes \
  -o ServerAliveInterval=30 -o ServerAliveCountMax=3 \
  -N -R 127.0.0.1:5038:127.0.0.1:5037 operator@mac-dev.example
```

This command remains running; a second terminal can work on the Mac. Stop only the verified owned relay, never a broad SSH/ADB process group. If the phone is physically moved to Mac USB, explicitly `unset ADB_SERVER_SOCKET` before using its local ADB server. Re-observe the phone before further mutations; the final transfer check saw the original Wi-Fi/mobile-data settings `1`/`0` unchanged.

## Commit handoff and next work

The next coding agent should commit the current isolated P0 first, then implement and commit P1–P5 in coherent steps on `feat/linked-local-dictionaries`. Use an approved Git author identity and run change-scoped verification. Do not push, open a PR, merge branches or deploy. Mac GitHub authentication was not usable over noninteractive SSH; it is not needed for this local-commit workflow. Never copy tokens, credential files or private keys.

When that agent finishes, report its branch, HEAD, commit list, tests and any remaining blockers to the user. The user will notify the Windows agent, which will import all Mac commits through SSH or a Git bundle into a **new local branch**. Do not import or merge now. The existing Windows `dev` has unrelated local work and must remain untouched; the user will decide when to merge the new local branch into it.

Continue the active plan in order:

1. **P1:** scoped Desktop/Android access, recursive bounded discovery and pairing, catalog/lifecycle, per-source availability, refresh/reconnect/unlink, and source-bound atomic persistent-index publication. Requalify TLD before admitting it; do not raise ceilings silently.
2. **P2:** typed device results, exact-case input, progressive composition, explicit empty selection and local-only network privacy.
3. **P3:** maintained inert HTML/CSS preparation, scoped resource hosts, theme/bridge isolation and malicious fixtures. Never mount raw publisher HTML from the spike.
4. **P4:** existing popups/settings, one active HTML viewer, original reading context and localization.
5. **P5:** packaged apps, no-copy/offline/replacement/security/V2-regression acceptance and measured resource budgets.

Recheck integration owners and relevant playbooks against current `dev` before each phase. Native P0 success is permission to begin P1, not to enable or merge an incomplete production feature.
