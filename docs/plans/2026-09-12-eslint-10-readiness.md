# ESLint 10 preparation

## Scope and outcome

Keep ESLint 9.39.5 and `@eslint/js` 9.39.5 installed for this preparation commit.
Pin React Hooks 7.1.1, which supports both ESLint majors. Its 32 errors reproduced
on ESLint 9; they were not new ESLint core rules.

The fixes publish latest callback refs in Web layout effects instead of render,
use reactive state for rendered/subscribed session identity, navigation intent
and caption-refresh status, and make event-only callback boundaries explicit.
Speech download names now belong to the generated asset rather than each render.
No new lint suppressions or test skips were added. The existing three TypeScript
Compiler-rule exclusions remain unchanged; this is not full React Compiler adoption.

Six new behavior cases cover suspended modal props, committed callback updates,
WebSocket/HTTP input dispatch, stable speech download names, and caption revision
refresh without a media-clock update. Existing reader tests retain resume,
account/revision isolation, OCR and progress assertions.

## Official migration-guide review

Source: [Migrate to v10.x](https://eslint.org/docs/latest/use/migrate-to-10.0.0).

| Change                         | Repository finding / action                                                                                                                                   |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node support                   | Current `>=22.12.0` is too broad. At the core-major bump, align it to a supported range such as `^22.13.0                                                     |     | >=24`and update`apps/desktop/scripts/electron-runtime.test.mjs`. CI selects Node 22; verify the resolved patch and editor Node runtime. |
| Flat config                    | Already in use. No tracked legacy ESLint flags or `eslint-env` comments found.                                                                                |
| File-relative config discovery | Set `tsconfigRootDir` to the Web config directory so parser resolution is independent of invocation directory.                                                |
| Recommended rules              | `no-unassigned-vars`, `no-useless-assignment`, and `preserve-caught-error` pass in the current JS/JSX scope. Do not silently expand the TypeScript ruleset.   |
| JSX references                 | At the core-major bump, reassess the JS uppercase `no-unused-vars` exemption; removing it on ESLint 9 would reintroduce false positives.                      |
| Removed APIs / RuleTester      | No affected tracked custom-rule, formatter, or ESLint API integrations found.                                                                                 |
| Jiti / glob / rule options     | Config is JavaScript. Existing globs and rule options do not need the documented conversions.                                                                 |
| Plugin compatibility           | Hooks 7.1.1, TypeScript-ESLint 8.68.0 and react-refresh 0.4.26 pass the isolated ESLint 10 trial; no refresh-plugin bump is necessary solely for this switch. |

## Verification

- Isolated ESLint **10.10.0** plus `@eslint/js` **10.0.1**, using the prepared
  repository plugins/config: **876 files, zero errors, 113 warnings**.
- ESLint 10 default file-relative config discovery from the repository root:
  the same 876 files, zero errors.
- `pnpm test:ci`: 16/16 tasks successful.
- Web production build and PDF worker contract: passed.
- Full browser E2E on a forced-cold, test-owned Vite server with retries disabled:
  96 passed; 10 existing environment-gated tests skipped.
- Isolated live FastAPI/FFmpeg workflows: 2 passed; final health reported zero errors.
- Desktop smoke, runtime/Inspector E2E and podcast full-player/Review E2E: passed.

Trial dependencies and detailed logs remain ignored under `.local/eslint10/`.
Only the Hooks dependency changes in the committed lockfile; ESLint, React,
Expo, Worklets and other locked packages remain unchanged.

## Next commit

Align the Node engine declaration and its contract test, update `eslint` and
`@eslint/js` together, verify the frozen lockfile and editor/CI runtimes, and run
the full gates with the **installed** ESLint 10 toolchain. The isolated trial is
readiness evidence, not a substitute for that final dependency verification.
