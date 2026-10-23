# Book Finale Lab

A small standalone animation prototype, not a product route. Its native app ID
is `com.lumoralingo.bookfinalelab`; it does not use accounts, book data, completion
writes, or the installed LumoraLingo app's storage.

- **Android / iOS:** Reanimated book motion and `react-native-fast-confetti` 2.0.2
  using Expo 57's pinned Skia 2.6.2.
- **Web / Electron:** CSS transforms driven by animation frames, plus
  `canvas-confetti` 1.9.4. Electron uses the repository's existing desktop runtime
  rather than installing a second copy.
- Pull upward anywhere on the sample page. Short pulls cancel. Continue past
  the readiness threshold and the book keeps moving; release closes it from its
  current position. Replay, reset and a reduced-motion switch are demo controls.

## Run

This directory has an independent pnpm workspace/lockfile. Install here, not by
adding its native dependencies to the product apps:

```sh
cd prototypes/book-finale
pnpm install --frozen-lockfile
pnpm android                 # native build; select the connected device
pnpm ios                     # native build; requires macOS/Xcode
```

Native projects are generated locally and ignored. The small scene-lifecycle config
plugin connects Expo 57's existing scene delegate, required by iOS 27; it keeps
window creation out of AppDelegate. Skia requires a native build;
JavaScript reload alone cannot add it to an existing shell. To use an already
installed demo shell, run `pnpm start`. The explicit IPv4-first loopback listener
keeps Expo's advertised `127.0.0.1` bundle URL reachable on both hosts.

Android USB connection:

```sh
adb -s <serial> reverse tcp:8093 tcp:8093
# Open this URL in the demo development client:
# book-finale-lab://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A8093
```

Browser and desktop (two terminals):

```sh
pnpm web                     # http://127.0.0.1:5187
pnpm desktop                 # standalone sandboxed Electron window
```

Desktop requires the root workspace dependencies and its Electron runtime to be
installed. There is no preload bridge, backend, protocol registration or product
bootstrap. The verification runner uses a temporary desktop profile.

## Check

```sh
pnpm typecheck
pnpm test
pnpm build
pnpm verify:browser
pnpm verify:browser -- --electron
```

Browser verification starts its own local server and checks short-pull cancellation,
continued movement beyond readiness, completion, replay, reduced motion and reset
during closing. It saves PNGs, a report, and browser video outside the repository
under the system temporary directory's `book-finale-lab` folder. Override the
parent with `FINALE_EVIDENCE_DIR`; `FINALE_ELECTRON_EXECUTABLE` can select an
explicit installed Electron executable.

Native acceptance must additionally use actual upward touch gestures and inspect
original video frames. Mocked tests or a finished-cover screenshot cannot prove
smooth native movement. Simulator coverage is not physical-iPhone coverage, and
development-build/recording frame timings are not release performance benchmarks.

## Deliberate limits

The sample cover and copy are fixtures. The two renderers share only the small
motion contract and fixture palette in `src/motion.ts`; there is no animation
framework or feature-state integration. Real book identity, Library cover geometry,
final-chapter eligibility and dismissal belong to the subsequent integration.
