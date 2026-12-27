# Native tab icon images

The iOS image provider keeps Expo NativeTabs / UIKit in charge of glass, geometry,
labels, selection and gestures. It owns only the tab item's template images. It
observes the documented react-native-screens navigation-state API, not a replaced
delegate or private UIKit subviews.

Geometry and timing remain in `packages/shared/src/navigationIconMotion.ts`.
Regenerate the bundled 120-Hz vector-frame table from the repository root:

```sh
node --experimental-strip-types apps/mobile/modules/noquitlingo-tab-icons/scripts/generate-icon-motion.mjs
node --experimental-strip-types apps/mobile/modules/noquitlingo-tab-icons/scripts/generate-icon-motion.mjs --check
```

The native renderer samples that table by elapsed time, rasterizes at the current
display scale and finishes at the exact resting frame. It does not duplicate the
motion equations. Only committed changes to a different tab animate; initial
focus, reselection, rejected/prevented navigation and foregrounding do not replay.
Reduced-motion changes and application/scene deactivation cancel to the rest pose.

The small screens patch supplies an optional image-provider factory and a per-tab
`ios.iconMotionResource` prop. It prevents ordinary async image loading from racing
a registered provider. Static SF Symbols remain a compatibility fallback for old
installed binaries without this module. Native changes require an iOS rebuild.
The `with-native-tab-icons` config plugin enables modular headers for RNSVG only,
so this mixed Swift/Objective-C pod can use the existing SVG path parser. It does
not switch the project to global modular headers or dynamic frameworks.

Android registers its `NoQuitLingoTabIcons` view through the existing
`../noquitlingo-native-tabs` Expo module/Gradle project. Its asset source set reads this
same frame table without copying it. `NoQuitLingoTabsView` supplies native route
selection to the Canvas/Choreographer icon owner; the default and selected React
templates stay independent of JS focus. Existing glass invalidation carries icon
redraws without changing material, layout or gesture ownership. Older Android
binaries retain their static glyph fallback. Native Android changes require an
Android rebuild as well.
