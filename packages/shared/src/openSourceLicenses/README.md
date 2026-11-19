# Bundled open-source licenses

`notices.json` is a curated subset of third-party notices for the About screen,
not an inventory of a release's full dependency or asset graph. It does not
replace notices packaged elsewhere. The project's own license remains in the
repository `LICENSE` and is not part of this catalog. Rows are ordered by
component name; `clients` describes where the component ships in standard builds
(including alternative in-app styles).

When updating an entry, copy the complete license or notice from the shipped
version, preserving its copyright and attribution. Keep the text in its
original language; only UI labels are localized. The current sources are:

| Component             | License source                                                    |
| --------------------- | ----------------------------------------------------------------- |
| Expo                  | Installed `expo/LICENSE`                                          |
| Ionicons              | `apps/mobile/assets/navigation/ionicons-LICENSE.txt`              |
| Lucide                | Both installed `lucide-react` and `lucide-react-native` `LICENSE` |
| Material Design icons | `apps/mobile/assets/navigation/android/LICENSE.material-icons`    |
| mdictlib              | `packages/native/mdict-reader/vendor/mdictlib/LICENSE`            |
| React                 | Installed `react/LICENSE`                                         |
| React Native          | Installed `react-native/LICENSE`                                  |
| React Router          | Installed `react-router/LICENSE.md`                               |

For installed packages, use the versions pinned by `pnpm-lock.yaml`. Recheck
this catalog when included components change. The screen works from this data
file and does not download license text at runtime.
