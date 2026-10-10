# Linked local dictionaries — scoped continuation results

## Status

The five pragmatic checks from the [initial handoff](2026-10-10-linked-local-dictionaries-scoped-final-handoff.md) have been exercised and their outcomes recorded. This is a **scoped continuation, not full original P5 qualification**. Normal releases remain disabled; catalogs remain `qualified: false`.

Validation ran in `C:/workspace/lumoralingo-mdict-p5`, branch `feat/linked-local-dictionaries-windows-p5`, from HEAD `e2cc87edccceb7399511167a7d7bc009d6408ca5`. The checks completed without a commit, primary-checkout import, push, PR, merge, deployment, worktree, dependency upgrade, or new benchmark framework. The user subsequently authorized a local commit of the scoped hook fix and these records in this independent clone; no primary-checkout import or publication was requested.

Evidence below is relative to the ignored root `tmp/linked-dictionaries-windows-p5/scoped-final/` in that clone. Receipts and non-secret drivers remain; temporary credentials and Windows user-data profiles have been retired. These paths are local evidence, not files available in a fresh clone.

## Outcomes and boundaries

| Item                                  | Observed outcome                                                                                                                                                                                                                                                                                                                | Qualification boundary                                                                                                                                                                 |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Android background/resume             | Fixed and verified in the fresh embedded acceptance APK: retired popup closes; reopening displays the real entry without a folder refresh.                                                                                                                                                                                      | Genuine source-replacement recovery remains intact. No native lifecycle redesign.                                                                                                      |
| Packaged Windows cold-offline Reading | Passed using the user-selected ordinary-account route, real frozen services for warm population, normal UI sign-in/upload/navigation, and natural caches. Both Python services were absent before the genuine cold restart. Cached Reading, a previously unqueried native entry/image, and local audio worked.                  | Unsigned experimental package and authored dictionary/content. The separate LocalProfile cold-offline route failed admission and is not qualified.                                     |
| Focused failure/privacy review        | Existing catalog permission-error, disposable-source replacement, and native cancellation tests passed. Actual Android account switch/logout retained the device catalog while account Libraries remained separate. Local-only lookups produced zero observed automatic word-endpoint attempts with Auto-Pronunciation enabled. | Mocked permission handling is not physical SAF revocation with registration retained. Native cancellation is not a killed-mid-build Android acceptance. Other app traffic was present. |
| Actual Android UI spots               | Light-theme definition text and image pixels were readable. A real uploaded audiobook transcript tap opened the existing dictionary modal; closing returned to the paused player. Appearance was restored to System.                                                                                                            | Authored silent PCM/SRT upload, not speech/ASR evidence or a podcast qualification. Existing experimental/compatibility warnings remain.                                               |
| Large-source sanity                   | Warm existing 1,473,950,498-byte source: long entry scrolled through three screenfuls; all ten popup open/close cycles rendered and returned to Reading. No obvious sustained main-process PSS growth in this sample.                                                                                                           | No cold-index rebuild, latency benchmark, renderer-child memory accounting, or leak proof.                                                                                             |

## Application change and retained verification

Only the original narrow shared-hook fix changes application code:

- `packages/shared/src/hooks/useDictionaryPresentation.ts`
- `packages/shared/src/hooks/useDictionaryPresentation.test.tsx`

A valid native `retired` event now follows the existing close path instead of being mislabeled `source-changed`. Real source revision/permission errors still use the existing catalog/recovery path. No API, native module, locale, or release-gate changes were added during the remaining checks.

The earlier focused verification is retained in `resume/result.json` and the initial handoff:

```bash
pnpm --filter @lumoralingo/shared test src/hooks/useDictionaryPresentation.test.tsx src/localDictionaries/reader.test.ts src/localDictionaries/presentation/page.test.ts
pnpm --filter @lumoralingo/shared typecheck
```

**21 tests passed; shared typecheck passed.** These unchanged checks were not rerun merely to repeat evidence. Actual Android resume/reopen acceptance was performed against the freshly embedded release, not Metro. Original red regression evidence is retained.

The continuation freshly ran the following small existing checks; all exited 0:

```bash
pnpm --filter @lumoralingo/shared test src/hooks/useDeviceDictionaryCatalog.test.tsx
node --test apps/desktop/scripts/local-dictionaries.test.mjs apps/desktop/scripts/local-dictionary-presentation.test.mjs
cargo test --manifest-path packages/native/mdict-reader/Cargo.toml --test persistent_index cancellation_and_source_replacement_never_trust_or_publish_stale_artifacts
```

Results: **3 shared tests, 2 Desktop script tests, and 1 native test passed**; the native test had 1 other test filtered out. Each command's stdout, stderr, and exit receipt are under `safety/`. Cargo compiled its test dependencies as part of the requested test; no separate rebuild/retry or full CI was run.

## Genuine Windows acceptance and retained failure

The passing journey is `windows/journey-1791608498665/result.json`, also referenced by `windows/last-journey.json`; driver log: `windows/journey-run-6-ordinary.log`.

It used the actual packaged `windows/package/win-unpacked/LumoraLingo.exe`, real frozen backend/dictionary sidecars, an isolated ordinary account, managed authored EPUB, and authored MDX/MDD/CSS. Warm checks covered definition, decoded image, actually playing local audio, and internal entry navigation. After normal close, both Python listeners were absent. The package then cold-restarted with backend and dictionary modes `off` and opened naturally cached Reading. Previously unqueried `unseen` rendered through the native host with an image. Local `apple` audio emitted `playing`, reached `readyState: 4`, and used `lumora-dictionary`. UI unlink preserved all authored original hashes; final listeners were absent and no forced package cleanup was needed.

No auth/cache/API response injection, fixture server, sandbox relaxation, or running-local-backend substitution was used.

The earlier genuine LocalProfile attempt remains a separate failure:

- `windows/journey-1791607974444/result.json` and `windows/journey-run-4.log`.
- Stage: `cold-launch-backend-off`.
- Cached shell restored but redirected to Sign in. Waiting for Reading's `unseen` token timed out after 45 seconds; unseen lookup was not reached.

The user explicitly selected **Ordinary-account route** after that failure. No LocalProfile/auth architecture change was authorized or made. Earlier selector/driver failures are also retained and were corrected only in the ignored driver, not application code.

## Android privacy, account ownership, and UI

The tested embedded variant was `com.lumoralingo.practice.linkedoffline` on device `8fc6a211`. The existing `com.lumoralingo.mdictp0` variant and its grant/data were preserved.

Normal sign-in, switching, and logout were used, not auth injection. The second owned account's Library was empty; switching back restored the first account's acceptance book. The linked device catalog was shared as intended, and remained Ready/enabled/local-only after logout and normal sign-in. No dictionary popup remained across the tested account transition. This verifies observed Library/account separation and device-catalog retention, not every learning-state mutation.

For the real Reading lookup, `safety/lookup-privacy-result.json` records **0 automatic word-endpoint attempts** during the observed window with local-only policy and Auto-Pronunciation enabled. There were **30 other requests**, including normal refresh, content, analytics, review, and synchronization traffic. This is endpoint-only observation, **not whole-app zero-network or a payload audit**. History/usages controls were disabled. No private dictionary bodies, authorization headers, passwords, or broad device diagnostics were added to this report.

The transcript was a real resumable upload to the owned backend: six-second mono 16 kHz silent PCM WAV with matching authored SRT. The managed audiobook `managed-a4d6dee3-5574-4edc-a8c6-246d29abf3d1` appeared as “Scoped Transcript Reader”. In intensive listening, tapping `apple` opened the existing dictionary modal and closing returned to the paused transcript. Zero automatic word-endpoint attempts were observed for that spot check too. This is uploaded-subtitle lookup evidence, not fabricated ASR success.

Receipts: `safety/result.json`, `android-ui/result.json`, `android-ui/upload-ready.json`, and transcript UI receipts. Screenshot contact sheet remains outside the repository at `C:/Temp/lumora-scoped-p5-ui/spot-checks.png`; the retained images are 214 × 478 thumbnails, not full-resolution device captures. System appearance and enabled Auto-Pronunciation were restored.

Physical single-tree SAF revocation while retaining registration was **not performed**: no narrow existing control was found, and clearing all permissions/app data or modifying original files was not an acceptable substitute. Killed-mid-build Android indexing likewise remains unqualified. The existing focused negative tests do not erase those limits.

## Limited responsiveness and memory evidence

`performance/result.json`, `cycles.json`, `long-entry-scroll.json`, and meminfo snapshots record a warm permitted external source, no explicit index rebuild/cache reset, and catalog `indexBytes=0`. Ten actual `apple` popup cycles completed; long entry `a` moved visibly through three scrolls.

| Sample                 | Main-process PSS (KiB) |
| ---------------------- | ---------------------: |
| Reading baseline       |                438,204 |
| Long entry open        |                484,521 |
| After 5 closed cycles  |                436,080 |
| After 10 closed cycles |                421,344 |

Closed-state WebView object counts were 2 then 1, not a growing live-surface count; native heap PSS rose approximately 2.3 MiB. These are basic sanity observations only. No quantitative latency claim or full-memory/leak conclusion is justified.

## Cleanup and primary preservation

`cleanup/result.json`, `cleanup/grants-before-unlink.json`, `cleanup/grants-after-unlink.json`, `cleanup/grants-final.json`, `cleanup/originals-after.txt`, and `windows/logout-result.json` record the cleanup:

- Normal **Remove from app** unlinked only the acceptance variant's folder/index registration. UID `10177` no longer had a URI-grant block; original variant UID `10213` retained the same grant block/hash.
- All three external source hashes and source filenames matched the established baseline. Originals were hashed on the phone, not copied to the host, modified, or deleted.
- Only owned diagnostic saved sessions were removed from the device; the current test account logged out normally. No server account/synced-learning deletion or all-app data clear occurred.
- The successful packaged offline profile was reopened with services still off, logged out through ordinary UI, and closed normally. All six driver-created Windows user-data profiles and their private account files were retired; result/log receipts and authored originals remain.
- Backend launcher PID `3928`, its listener descendant PID `8696`, and relay PID `22028` had their identities/ancestry verified immediately before exact owned process-tree termination. Ports `18890`/`18893` and packaged processes were absent afterward.
- Only the owned `tcp:18893` ADB reverse was removed; unrelated screen-sharing mapping was preserved. Radio settings and screen timeout matched baseline. The acceptance variant was stopped and the original `com.lumoralingo.mdictp0/.MainActivity` restored to foreground.
- The exact appended Argent secret block was removed. Unrelated secret bytes matched their original baseline. The four owned private backend/account/block files were removed; no broad secret-file sweep was used.
- All **5,402 primary tracked-file hashes**, the primary index, HEAD/dev/feature refs, and existing user modification matched the baseline. Primary remains `dev` at `ddd1063e6af9d37f64a92d63b5a467b850d8be2e`; its sole dirty tracked file remains `docs/plans/2026-10-08-all-client-local-first-runtime-audit.md`.

Final whitespace/link/formatter verification is recorded in `cleanup/final-verification.json`. No broader runtime suite was started solely for these result documents. The session self-evolution audit kept a small reusable offline-admission lesson in the existing ignored domain notes; no maintained playbook or root agent memory was changed.

## Still not claimed

- Full original P5 completion, catalog qualification, normal release enablement, or licensed-source compatibility certification.
- LocalProfile cold-offline Reading admission.
- Physical revoked-grant recovery with a retained registration, killed-mid-build Android index safety, or broad storage/URI failure coverage.
- Speech/ASR or podcast cross-platform acceptance.
- Cold/large-index performance, a latency budget, renderer-child memory accounting, or proof of no leak.

Any further work on those boundaries should be explicitly scoped rather than silently expanding this continuation into another qualification campaign.
