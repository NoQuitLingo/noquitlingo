// Ionicons, Copyright (c) 2015-present Ionic, MIT licensed.
// Pinned upstream d1e2c48641fd5f4910ee42a144dc1c84b1a9a4ee.
// See assets/navigation/ionicons-LICENSE.txt. Adapted color inheritance;
// Home has a closed outline and filled door; Stats omits the axis and recenters
// the viewBox. Library uses inset spine marks and softer corners.
// The filled-earcup headphones are an original local glyph.
import type { ReactNode } from "react";
import {
  Platform,
  processColor,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import {
  requireNativeViewManager,
  requireOptionalNativeModule,
} from "expo-modules-core";
import { SvgXml } from "react-native-svg";

const originalIcons = {
  nav: "home",
  library: "library",
  podcast: "podcast",
  index: "review",
  stats: "stats",
} as const;

// A shared Metro may still serve older installed binaries. Keep their accepted
// static artwork until the native image owner is available in that binary.
const NativeIcon =
  Platform.OS === "android" && requireOptionalNativeModule("LumoraTabIcons")
    ? requireNativeViewManager<{
        icon: string;
        tabKey: string;
        selectedTemplate: boolean;
        color: number;
        style: StyleProp<ViewStyle>;
      }>("LumoraTabIcons")
    : null;

const headphonesGlyph =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M3 15v-3a9 9 0 0 1 18 0v3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><rect x="3.1" y="12" width="4.4" height="10" rx="2" fill="currentColor" transform="rotate(-12 5.5 17)"/><rect x="16.5" y="12" width="4.4" height="10" rx="2" fill="currentColor" transform="rotate(12 18.5 17)"/></svg>';

const glyphs = {
  podcast: [headphonesGlyph, headphonesGlyph],
  nav: [
    '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><path d="M80,212V448a16,16,0,0,0,16,16H416a16,16,0,0,0,16-16V212" style="fill:none;stroke:currentColor;stroke-linecap:round;stroke-linejoin:round;stroke-width:32px"/><path d="M480,256,266.89,52c-5-5.28-16.69-5.34-21.78,0L32,256" style="fill:none;stroke:currentColor;stroke-linecap:round;stroke-linejoin:round;stroke-width:32px"/><polyline points="400 179 400 64 352 64 352 133" style="fill:none;stroke:currentColor;stroke-linecap:round;stroke-linejoin:round;stroke-width:32px"/><rect x="200" y="304" width="112" height="160" rx="8" fill="currentColor"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><path d="M261.56,101.28a8,8,0,0,0-11.06,0L66.4,277.15a8,8,0,0,0-2.47,5.79L63.9,448a32,32,0,0,0,32,32H192a16,16,0,0,0,16-16V328a8,8,0,0,1,8-8h80a8,8,0,0,1,8,8l0,136a16,16,0,0,0,16,16h96.06a32,32,0,0,0,32-32l0-165.06a8,8,0,0,0-2.47-5.79Z"/><path d="M490.91,244.15l-74.8-71.56,0-108.59a16,16,0,0,0-16-16h-48a16,16,0,0,0-16,16l0,32L278.19,40.62C272.77,35.14,264.71,32,256,32h0c-8.68,0-16.72,3.14-22.14,8.63L21.16,244.13c-6.22,6-7,15.87-1.34,22.37A16,16,0,0,0,43,267.56L250.5,69.28a8,8,0,0,1,11.06,0L469.08,267.56a16,16,0,0,0,22.59-.44C497.81,260.76,497.3,250.26,490.91,244.15Z"/></svg>',
  ],
  library: [
    '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><rect x="32" y="96" width="64" height="368" rx="24" ry="24" style="fill:none;stroke:currentColor;stroke-linejoin:round;stroke-width:30px"/><line x1="160" y1="224" x2="192" y2="224" style="fill:none;stroke:currentColor;stroke-linecap:round;stroke-linejoin:round;stroke-width:30px"/><line x1="160" y1="400" x2="192" y2="400" style="fill:none;stroke:currentColor;stroke-linecap:round;stroke-linejoin:round;stroke-width:30px"/><rect x="112" y="160" width="128" height="304" rx="24" ry="24" style="fill:none;stroke:currentColor;stroke-linejoin:round;stroke-width:30px"/><rect x="256" y="48" width="96" height="416" rx="24" ry="24" style="fill:none;stroke:currentColor;stroke-linejoin:round;stroke-width:30px"/><path d="M422.46,96.11l-40.4,4.25c-11.12,1.17-19.18,11.57-17.93,23.1l34.92,321.59c1.26,11.53,11.37,20,22.49,18.84l40.4-4.25c11.12-1.17,19.18-11.57,17.93-23.1L445,115C443.69,103.42,433.58,94.94,422.46,96.11Z" style="fill:none;stroke:currentColor;stroke-linejoin:round;stroke-width:30px"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><path d="M64,480H48a32,32,0,0,1-32-32V112A32,32,0,0,1,48,80H64a32,32,0,0,1,32,32V448A32,32,0,0,1,64,480Z"/><path d="M240,176a32,32,0,0,0-32-32H144a32,32,0,0,0-32,32v28a4,4,0,0,0,4,4H236a4,4,0,0,0,4-4Z"/><path d="M112,448a32,32,0,0,0,32,32h64a32,32,0,0,0,32-32V418a2,2,0,0,0-2-2H114a2,2,0,0,0-2,2Z"/><rect x="112" y="240" width="128" height="144" rx="2" ry="2"/><path d="M320,480H288a32,32,0,0,1-32-32V64a32,32,0,0,1,32-32h32a32,32,0,0,1,32,32V448A32,32,0,0,1,320,480Z"/><path d="M495.89,445.45l-32.23-340c-1.48-15.65-16.94-27-34.53-25.31l-31.85,3c-17.59,1.67-30.65,15.71-29.17,31.36l32.23,340c1.48,15.65,16.94,27,34.53,25.31l31.85-3C484.31,475.14,497.37,461.1,495.89,445.45Z"/></svg>',
  ],
  index: [
    '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><rect x="64" y="176" width="384" height="256" rx="28.87" ry="28.87" style="fill:none;stroke:currentColor;stroke-linejoin:round;stroke-width:32px"/><line x1="144" y1="80" x2="368" y2="80" style="stroke:currentColor;stroke-linecap:round;stroke-miterlimit:10;stroke-width:32px"/><line x1="112" y1="128" x2="400" y2="128" style="stroke:currentColor;stroke-linecap:round;stroke-miterlimit:10;stroke-width:32px"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><path d="M368,96H144a16,16,0,0,1,0-32H368a16,16,0,0,1,0,32Z"/><path d="M400,144H112a16,16,0,0,1,0-32H400a16,16,0,0,1,0,32Z"/><path d="M419.13,448H92.87A44.92,44.92,0,0,1,48,403.13V204.87A44.92,44.92,0,0,1,92.87,160H419.13A44.92,44.92,0,0,1,464,204.87V403.13A44.92,44.92,0,0,1,419.13,448Z"/></svg>',
  ],
  stats: [
    '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="48 32 464 464"><rect x="96" y="224" width="80" height="192" rx="20" ry="20" style="fill:none;stroke:currentColor;stroke-linecap:round;stroke-linejoin:round;stroke-width:32px"/><rect x="240" y="176" width="80" height="240" rx="20" ry="20" style="fill:none;stroke:currentColor;stroke-linecap:round;stroke-linejoin:round;stroke-width:32px"/><rect x="383.64" y="112" width="80" height="304" rx="20" ry="20" style="fill:none;stroke:currentColor;stroke-linecap:round;stroke-linejoin:round;stroke-width:32px"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="48 32 464 464"><path d="M156,432H116a36,36,0,0,1-36-36V244a36,36,0,0,1,36-36h40a36,36,0,0,1,36,36V396A36,36,0,0,1,156,432Z"/><path d="M300,432H260a36,36,0,0,1-36-36V196a36,36,0,0,1,36-36h40a36,36,0,0,1,36,36V396A36,36,0,0,1,300,432Z"/><path d="M443.64,432h-40a36,36,0,0,1-36-36V132a36,36,0,0,1,36-36h40a36,36,0,0,1,36,36V396A36,36,0,0,1,443.64,432Z"/></svg>',
  ],
} as const;

export function AndroidTabIcon({
  name,
  tabKey,
  focused,
  color,
  size,
  fallback,
}: {
  name: string;
  tabKey: string;
  focused: boolean;
  color: string;
  size: number;
  fallback?: ReactNode;
}) {
  if (NativeIcon && Object.hasOwn(originalIcons, name)) {
    const nativeColor = processColor(color);
    return (
      <NativeIcon
        icon={originalIcons[name as keyof typeof originalIcons]}
        tabKey={tabKey}
        selectedTemplate={focused}
        color={typeof nativeColor === "number" ? nativeColor : -16777216}
        style={{ width: size, height: size }}
      />
    );
  }
  if (!Object.hasOwn(glyphs, name)) return fallback ?? null;
  const pair = glyphs[name as keyof typeof glyphs];
  // The stack needs height, not the extra width that made its filled tile dominate.
  const iconWidth = name === "stats" ? size + 1 : size;
  const iconHeight = name === "index" ? size + 4 : iconWidth;
  return (
    <SvgXml
      xml={pair[focused ? 1 : 0]}
      width={iconWidth}
      height={iconHeight}
      preserveAspectRatio={name === "index" ? "none" : "xMidYMid meet"}
      color={color}
      fill={color}
    />
  );
}
