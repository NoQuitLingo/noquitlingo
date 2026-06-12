# Mobile Podcast Playlist Row Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make Mobile Podcast playlist rows fit the existing app style by replacing the right-side text `Play` pill with a borderless icon action.

**Architecture:** Keep `PodcastPlaylistList` data flow and playback behavior unchanged. Update only the `PodcastPlaylistListSurface` presentation so playlist navigation remains on the row body, while starting playback uses the same lightweight `p-2` action treatment as the row delete button.

**Tech Stack:** Expo React Native, NativeWind, lucide-react-native, existing mobile UI tokens.

---

### Task 1: Replace Playlist Play Pill

**Files:**
- Modify: `apps/mobile/src/features/podcast/PodcastPlaylistList.tsx`

**Step 1: Inspect the current surface**

Confirm `PodcastPlaylistListSurface` renders a rounded text pill around lines 76-93 and imports `STYLE_TINT_PRIMARY` only for that pill.

**Step 2: Implement the focused UI change**

Replace the text pill with a borderless `TouchableOpacity className="p-2"` using `PlayCircle`. Preserve `ActivityIndicator` when `playingPlaylistId === item.id`, keep `disabled={playingPlaylistId !== null}`, and keep `onPlayFromTop(item)`.

**Step 3: Remove unused styling imports**

Remove `STYLE_TINT_PRIMARY` if it is no longer used. Keep `STYLE_BORDER_DEFAULT` for the row border.

**Step 4: Verify visually covered states**

Check `apps/mobile/src/storybook/patterns/PodcastPlaylists.stories.tsx` still covers populated, delete-enabled, and loading-disabled states without needing behavior changes.

### Task 2: Focused Verification

**Files:**
- Verify: `apps/mobile/src/features/podcast/PodcastPlaylistList.tsx`
- Verify: `apps/mobile/src/storybook/patterns/PodcastPlaylists.stories.tsx`

**Step 1: Run a focused static check**

Run the smallest available mobile TypeScript or lint command that covers this file.

**Step 2: Report any broader gate not run**

If a full mobile gate is too broad for this small visual change, report that it was not run and state the focused command output.
