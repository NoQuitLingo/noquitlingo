# Linked local dictionaries (Expo native module)

Android and iOS use the existing client-only catalog, source tabs, and Settings UI.
No server import API, account token, dictionary upload, full corpus copy, or
publisher-specific parser is involved. Original MDX/MDD files remain read-only.

## Apple build

The iOS adapter requires **iOS 18.4 or newer**. This is the first iOS version with
public `WKUIDelegate` control to cancel publisher file-upload panels. The rest of
the application can keep its existing minimum iOS version. Expo Go and older
native shells without this module report the capability as unavailable.

On macOS, install Xcode and the pinned Rust toolchain/targets:

```sh
rustup toolchain install 1.98.1
rustup target add --toolchain 1.98.1 aarch64-apple-ios aarch64-apple-ios-sim
python3 apps/mobile/modules/local-dictionaries/scripts/build_native_ios.py
```

The CocoaPods specification invokes the same source-hashed build before linking.
The ignored `build/MdictReader.xcframework` contains ARM64 device and ARM64
simulator static libraries. Intel simulators are not currently included. The
C header is exposed through the pod's generated umbrella; Swift never owns a
borrowed source descriptor and frees each Rust response exactly once. The
third-party notices are packaged in `LocalDictionaryNotices.bundle`.

Normal prebuilds enable the native capability. Set
`LUMORALINGO_LINKED_DICTIONARIES_ENABLED=0` before prebuild to opt out on either
mobile platform. `LUMORALINGO_LINKED_DICTIONARIES_ACCEPTANCE=1` instead selects
isolated `.linkeddev` app identities on Android **and** iOS; it does not override
the capability opt-out. Native changes require a fresh shell, not an OTA update.

## iOS ownership and scope

- Files folder selection is open-in-place (`UTType.folder`, `asCopy: false`).
  Persisted bookmarks/catalog/indexes live in backup-excluded Application Support.
- Each read resolves its bookmark, retains security-scoped access, coordinates
  the original file and opens descendants read-only with `openat`/`O_NOFOLLOW`.
  Private indexes are derived data, never replacements for originals.
- Normal linking configures companion resources automatically: a complete
  one-MDX subtree is a dictionary bundle; mixed folders match only unambiguous
  same-stem files and numbered MDD parts. Review resources remains an advanced
  override for shared/ambiguous layouts. Automatic choices follow rescans;
  explicitly saved selections (including empty) remain unchanged. A dictionary
  never receives every neighboring dictionary's resources just because their
  common parent was linked.
- Two lookup workers and a separate visible-page queue share eight admitted jobs.
  Cancellation stops publication immediately; running jobs retain access and
  native cancellation tokens until actual completion.
- WKWebView uses a fresh nonpersistent data store and a random page-scoped
  `noquitlingo-dictionary:` origin. The scheme handler resolves only approved logical
  resources; it never exposes the selected folder using `loadFileURL`.
- Publisher HTML/CSS/JS runs without app message handlers, credentials, arbitrary
  file access, popups, downloads, or file-upload panels. CSP and native navigation
  restrictions are not an all-channel network-firewall claim. Per-source
  enablement is separate from publisher networking.
- The native navigation delegate emits bounded `entry://` targets for link
  activations. The in-app viewer follows them locally in the same linked
  dictionary, without granting access to app or online lookup services.
  `sound://` uses source-local native audio; Speex uses the
  same bounded Rust decoder as Android/Desktop. Failed optional fonts use system
  fallback; optional audio/images do not discard the readable definition.
- Close, background, source/account retirement and replacement cancel page work
  and stop audio. Stopped WebKit scheme tasks receive no further callbacks.

The iOS Share sheet offers linked dictionaries independently of in-app source
selection. It uses existing indexes or the bounded indexless reader; it does not
build indexes. For a corpus too large for indexless lookup, use **Rebuild index**
from the dictionary’s options in the app. This does not enable it in the reader.

Resident local Files folders are the initial provider target. A persisted
bookmark alone does not establish offline residency or qualify every third-party
File Provider. Physical-device/provider and broad publisher compatibility checks
must be reported separately from simulator/build evidence. Catalogs retain
`qualified: false`.

## Focused native tests

`ios/Tests/DictionaryTests.swift` covers the real Rust reader, native index,
explicit MDD grants, persistence, changed originals, cancellation, Speex, and a
native WKWebView. Only generated, redistributable synthetic dictionaries are used.

In an isolated macOS checkout, generate fixtures **once into a new directory**:

```sh
mkdir -p apps/mobile/modules/local-dictionaries/build/test-fixtures
cargo +1.98.1 run --locked --manifest-path packages/native/mdict-reader/Cargo.toml \
  --bin mdict-fixture -- apps/mobile/modules/local-dictionaries/build/test-fixtures
```

After Expo prebuild, add the following immediately before `use_expo_modules!`
in the **generated test checkout's** `apps/mobile/ios/Podfile`, then run
`pod install`. This configuration is only for the standalone native test host:

```ruby
pod 'LocalDictionaries', :path => '../modules/local-dictionaries', :testspecs => ['Tests']
```

After native tests, **remove that override**, run `pod install` again and build
the normal Expo app separately. Expo skips provider registration for a predeclared
pod; a native XCTest pass under that override is not app-registration evidence.
Verify that the normal generated `ExpoModulesProvider.swift` includes
`LocalDictionariesModule`. Global `includeTests` also enables unrelated Expo test
suites and their extra dependencies, so it is not the focused gate.

Run the generated `LocalDictionaries-Unit-Tests` scheme using `xcodebuild test`
and an explicitly selected, disposable ARM64 iOS simulator. Do not replace an
existing user's app or erase their simulator data for these checks. Build the
normal Expo app scheme separately to cover module registration and linking.
