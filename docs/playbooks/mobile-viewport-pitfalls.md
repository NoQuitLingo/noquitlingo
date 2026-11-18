# Mobile Viewport & Full-Screen Layout Pitfalls (Web)

> Viewport pitfalls for full-screen Web pages in physical mobile browsers (2026-02).
>
> Applies to full-screen pages with `overflow-hidden` layouts, such as intensive listening and Audiobook players.
> Chrome DevTools device emulation cannot reproduce these issues—verify them on a physical device.

---

## 1. `min-h-screen` kills `h-dvh`

### Symptom

Bottom controls (SEG / A-B / speed buttons) are clipped in Chrome on a physical device, leaving only part of the UI visible. DevTools device emulation looks normal.

### Root Cause

```css
/* BAD */
.container {
  height: 100dvh; /* Dynamic viewport height: smaller while the address bar is visible */
  min-height: 100vh; /* Large viewport height: includes the area behind the address bar */
}
```

CSS rule: **When `min-height > height`, `min-height` wins**.

On a physical device with the address bar visible, `100vh > 100dvh`. As a result, `min-h-screen` stretches the container to the large viewport size, and `overflow-hidden` clips the part outside the visible area.

DevTools emulation has no real address bar, so `100vh == 100dvh` and the bug never appears there.

### Fix

Use a CSS cascade fallback, **not `min-height`**:

```css
/* GOOD — define in index.css under @layer utilities */
.h-safe-viewport {
  height: 100vh; /* Fallback for browsers without dvh support */
  height: 100dvh; /* Overrides the first line in browsers that support dvh */
}
```

In Tailwind, use `className="h-safe-viewport"` instead of `h-dvh min-h-screen`.

### Key Rule

> **Never use `min-h-screen` as a fallback for `h-dvh`; they conflict.**

---

## 2. Whole-page swipe / address bar gesture

### Symptom

The entire full-screen page can be swiped vertically on a physical device, showing or hiding the address bar and moving the whole UI with it. This does not happen in DevTools emulation.

A typical variant on the Reading detail page: on first entering `/reading?source_id=...`, the top toolbar (back button / frequent-word toggle) is missing. It appears only after a slight upward swipe, such as scrolling in the collocation-level area.

### Root Cause

Two factors combine:

1. **`body { min-height: 100vh }`** in global CSS: on mobile, `100vh` is the large viewport height. The body exceeds the visible area, so the browser treats the document as scrollable and allows swipe gestures to control the address bar.
2. **Overscroll chaining**: when an inner scroll area, such as a subtitle list, reaches its top or bottom boundary, scrolling propagates to the document and triggers the address-bar gesture.

### Fix — Three Required Layers

| Layer             | Technique                                                                | Purpose                                                                                                           |
| ----------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| Root container    | `fixed inset-0` (not `h-dvh`/`h-safe-viewport`)                          | Remove it from document flow, lock its dimensions to the visual viewport, and leave no document content to scroll |
| html/body         | Set `overflow: hidden` in `useEffect` on mount and restore it on unmount | Disable scrolling at the document level, using the same pattern as modal libraries                                |
| Inner scroll area | `overscroll-y-contain`                                                   | Break the scroll chain so reaching an inner boundary does not propagate to the document                           |

Also add `overscroll-none` to the root container as a safeguard.

#### Code: Root container

```tsx
// UnifiedPlayerView.tsx
<div className="fixed inset-0 bg-[#0a0f0d] flex flex-col overflow-hidden overscroll-none">
```

#### Code: Body lock useEffect

```tsx
// At the top level of the component
useEffect(() => {
  const html = document.documentElement;
  const body = document.body;
  const origHtml = html.style.overflow;
  const origBody = body.style.overflow;
  html.style.overflow = "hidden";
  body.style.overflow = "hidden";
  return () => {
    html.style.overflow = origHtml;
    body.style.overflow = origBody;
  };
}, []);
```

#### Code: Inner scroll area

```tsx
// AudioContentRenderer.tsx — subtitle scroll area
<div className="flex-1 overflow-y-auto overscroll-y-contain ...">
```

### Why `fixed inset-0` instead of `h-safe-viewport`?

`h-safe-viewport` (`height: 100dvh`) fixes height calculation, but the container remains in document flow. As long as the body is larger than the viewport because of the global `min-height: 100vh`, the browser can still initiate document-level scrolling. `fixed inset-0` removes the container from document flow and addresses the source of the problem.

### Reading case notes

- The article detail area on `/reading` (ReaderView) is not a player, but it has the same full-screen page with inner scrolling structure and can trigger the same issue on a physical device.
- Use a fixed root shell, preserving the title-bar offset in the Desktop shell:

```tsx
<div className="fixed inset-x-0 bottom-0 top-[var(--lumoralingo-titlebar-height,0px)] flex flex-col overflow-hidden overscroll-none">
```

- Lock `html/body` scrolling on mount and restore it on unmount. If necessary, first call `window.scrollTo(0, 0)` to clear an inherited scroll position.

---

## 3. Mobile controls must be compact

### Symptom

Bottom playback controls stack into 3–4 rows on mobile, exceeding the available space and clipping or squeezing the bottom buttons.

### Root Cause

Controls that fit in a single desktop row double in height when stacked with `flex-col` below the `sm` breakpoint. The address bar and bottom toolbar further reduce available space by 100–120px.

### Fix — Spotify / Apple Podcasts Layout Pattern

```
 0:42 ──────── progress ──────── 21:11    ← Times aligned to either end of the progress bar
       [-30s]  [|<]  [▶]  [>|]  [+30s]   ← Playback buttons centered symmetrically
      [SEG] [A] [B] [A-B] [CLR] [1x]     ← Auxiliary tools centered
```

Key principles:

- **Place time labels beside the progress bar** (`justify-between`), not in a separate row.
- **Keep only transport controls in the playback-button row** so Play stays perfectly centered.
- **Give auxiliary actions their own row**, with small, evenly spaced, centered buttons.
- **Hide redundant status text on mobile** when button highlighting already conveys the state, such as Loop mode.
- Reduce padding, gaps, and icon sizes on mobile (`py-1.5`/`gap-1.5`/`w-4 h-4`), restoring desktop sizes with `sm:`.

### Reference

- `AudioContentRenderer.tsx` — `PlayerControls` component
- `UnifiedPlayerView.tsx` — root container

---

## Quick Checklist

When creating a full-screen page:

- [ ] Use `fixed inset-0` for the root container, not `h-dvh`/`h-screen`/`min-h-screen`.
- [ ] Lock `html/body` overflow on mount and restore it on unmount.
- [ ] Add `overflow-hidden overscroll-none` to the root container.
- [ ] Add `overscroll-y-contain` to the sole inner scroll area.
- [ ] Keep mobile controls compact: time labels beside the progress bar, a purely centered button row, and no redundant text.
- [ ] **Verify on a physical device**, not only in DevTools emulation.
