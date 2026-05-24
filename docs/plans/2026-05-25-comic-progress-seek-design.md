# Comic Progress Seek Design

## Goal

Support clicking the bottom comic progress control on Web and Mobile to jump directly to the selected page.

The jump must begin rendering around the target page. Scroll readers must not animate through skipped pages, because intermediate scroll updates would expand image loading windows for pages the user intentionally skipped.

## Current Context

- Web reader: `apps/web/src/views/comic/ComicReaderView.tsx`
- Mobile reader: `apps/mobile/src/features/visual-reading/ComicReaderScreen.tsx`
- Shared per-platform state helpers: `comicReaderState.ts`
- Progress anchor contract: `{ kind: "page", index }` with 0-based dense page indexes.
- Paged mode already loads only current and adjacent pages.
- Scroll mode has bounded image loading windows, but current imperative navigation can smooth-scroll or animate.

## Design

Add a small seek helper on both platforms:

```ts
getComicPageIndexFromProgressRatio(ratio, pageCount)
```

The helper clamps ratio and page count, maps `0` to page `0`, maps `1` to the final page, and rounds to the nearest page for middle clicks.

Web will make the bottom progress pill clickable with pointer coordinates. The seek path will update current page, mark progress dirty, and in scroll mode reset `scrollLoadedPageIndexes` to a fresh target-centered window before using non-smooth `scrollTo(..., behavior: "auto")`.

Mobile will make `PageProgressPill` pressable and use the press location to compute the seek ratio. In scroll mode it will reset the loaded image window and call `FlatList.scrollToIndex({ animated: false })`.

## Non-Goals

- No draggable scrubber in this change.
- No backend API changes.
- No comic asset URL changes.
- No change to source id or progress persistence contracts.

## Verification

- Add unit coverage for ratio-to-page mapping in Web and Mobile state tests.
- Run focused Web and Mobile comic state tests.
- Run relevant typechecks after implementation.
