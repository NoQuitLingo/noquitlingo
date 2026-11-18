# ESLint 10 migration

## Preparation: `608efb75`

The preparation commit retained ESLint 9.39.5 and `@eslint/js` 9.39.5 while
pinning React Hooks 7.1.1, which supports both ESLint majors. Its 32 errors
reproduced on ESLint 9; they were not new ESLint core rules.

The fixes publish latest callback refs in Web layout effects instead of render,
use reactive state for rendered/subscribed session identity, navigation intent
and caption-refresh status, and make event-only callback boundaries explicit.
Speech download names now belong to the generated asset rather than each render.
No new lint suppressions or test skips were added. The existing three TypeScript
Compiler-rule exclusions remain unchanged; this is not full React Compiler adoption.

Six behavior cases cover suspended modal props, committed callback updates,
WebSocket/HTTP input dispatch, stable speech download names, and caption revision
refresh without a media-clock update. Existing reader tests retain resume,
account/revision isolation, OCR and progress assertions.

Preparation verification passed: isolated ESLint 10 trial (876 files, zero
errors), full JS gate, Web/PDF build, 96 forced-cold browser tests without retries
(10 existing environment gates), two live-backend workflows, and Desktop
smoke/runtime/Inspector/full-player E2E.

## Installed core upgrade

- ESLint **10.10.0** and `@eslint/js` **10.0.1** are now installed together.
- Existing Hooks 7.1.1, TypeScript-ESLint 8.68.0 and react-refresh 0.4.26 remain
  unchanged; their ESLint peer snapshots now bind to the installed major.
- The workspace Node range is **`^22.13.0 || >=24`**, also asserted by the Desktop
  runtime contract. Node 22.12 and Node 23 are intentionally excluded.
- Native JSX reference tracking replaces the JS uppercase-name exemption.
  Explicit underscore placeholders remain allowed; genuinely unused uppercase
  names and missing JSX imports are now checked.
- Three config tests cover JSX references, the new recommended rules, and
  file-relative config discovery / TypeScript project anchoring.

### Official migration-guide review

Source: [Migrate to v10.x](https://eslint.org/docs/latest/use/migrate-to-10.0.0).

| Change                      | Finding / action                                                                                                                                                                                                       |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node support                | The minimum accepted Node 22.13.0 passed uncached whole-Web lint. The local VS Code executable embeds compatible Node 24.18.1. CI and Docker continue selecting Node 22; hosted CI and image builds were not run here. |
| Flat config                 | Already in use. No tracked legacy ESLint flags or `eslint-env` comments found.                                                                                                                                         |
| File-relative discovery     | `tsconfigRootDir` is anchored to the Web config directory. Repository-root invocation is verified.                                                                                                                     |
| Recommended rules           | `no-unassigned-vars`, `no-useless-assignment`, and `preserve-caught-error` remain enabled in the existing JS/JSX scope. TypeScript's ruleset was not expanded.                                                         |
| JSX references              | Removed the obsolete uppercase exemption and added positive/negative lint fixtures.                                                                                                                                    |
| Removed APIs / RuleTester   | No affected tracked custom-rule, formatter, or ESLint API integrations found.                                                                                                                                          |
| Jiti / globs / rule options | Config is JavaScript. Existing globs and options need none of the documented conversions.                                                                                                                              |

### Installed-toolchain verification

- `pnpm install --frozen-lockfile`: passed. Only the two core dependency
  declarations change; plugin peer rebinding and ESLint's own transitive changes
  are expected. Retained package metadata and the native stack are unchanged.
- Official portable Node **22.13.0**, verified against upstream SHA-256 sums:
  uncached root invocation linted **877 files, zero errors, 113 existing warnings**.
  No system Node installation or user editor settings were changed.
- `pnpm test:ci`: **16/16 tasks passed, no cached tasks**.
- Web production build and PDF worker contract: passed.
- Desktop smoke and runtime/Inspector E2E: passed.
- Two isolated live FastAPI/FFmpeg workflows: passed; final backend health
  reported zero errors. Owned backend stopped after verification.

Detailed logs and the portable validation runtime remain ignored under
`.local/eslint10-upgrade/`; preparation artifacts remain in `.local/eslint10/`.
The 113 warnings are retained, not suppressed. Future warning cleanup and full
React Compiler adoption remain separate work.
