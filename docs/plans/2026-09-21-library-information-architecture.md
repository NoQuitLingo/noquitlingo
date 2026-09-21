# Library Information Architecture

## Problem

LumoraLingo currently presents `Sources` as both a primary product area and a technical origin concept. Home also opens `Reading Sources`, `Audiobook Sources`, and `Visual Reading` collection views that duplicate only part of the dedicated Podcast, Audiobook, and Comic experiences.

That split creates two user-visible libraries with different data contracts. In particular, the generic local-source shelf reads only scanner-managed local audiobook files, while the dedicated Audiobook library also includes RSS subscriptions. A subscribed audiobook can therefore appear from Home and disappear from Sources > Audio even though both surfaces look like the same product.

The product is not released, so this migration is a clean cut. There are no redirects or aliases for the former user-facing Sources routes.

## Decision

Use **Library** as the single user-facing entry point for owned, imported, or followed learning content.

Library has four **categories**:

- **Books**
- **Audiobooks**
- **Podcasts**
- **Comics**

Each category opens its domain-owned hub. The shared Library navigation owns only category switching and visual consistency; it does not aggregate domain data or behavior into a generic library service.

Use **source** only for an item's origin or acquisition channel, such as an uploaded file, a server folder, or an RSS feed. Source management belongs inside the relevant domain hub's add/manage flow and may appear as provenance metadata. `Source` is not a top-level destination or a synonym for content.

Use **collection** only for user- or system-defined groupings within a category, such as book collections. Do not call the four Library categories collections in user-facing copy.

## Canonical Navigation

### Web and desktop shell

| User destination | Canonical route | Domain owner          |
| ---------------- | --------------- | --------------------- |
| Library / Books  | `/library`      | local reading library |
| Audiobooks       | `/audiobook`    | audiobook library     |
| Podcasts         | `/podcast`      | podcast hub           |
| Comics           | `/comic`        | comic library         |

The route hierarchy stays domain-oriented internally. A shared Library category control makes these routes one product area without forcing one route tree or one data model.

The global top navigation uses `Library`, points to `/library`, and is active in all four category hubs and their learning descendants where the global navigation is shown.

Remove the `/sources` route. Do not redirect it.

### Mobile shell

The bottom tab is `Library`, implemented by `/(tabs)/library`, and opens Books. The other categories remain domain-owned stack routes (`/audiobook`, `/podcast`, and `/comic`) and expose the same Library category control.

Remove `/(tabs)/sources`, `/sources`, `tabSources`, and related route aliases. Callers use `tabLibrary` or the relevant domain route directly.

## Home Contract

Home remains a preview and resume surface, not a second library implementation.

- Category headers open their canonical domain hubs.
- Empty-state setup actions open the relevant hub's add/discovery flow.
- Preview cards may deep-link to a domain item when a stable domain route exists; otherwise they open the owning hub.
- Home no longer renders nested collection or source-detail products under `/nav`.
- Old `?collection=` and `?source=` navigation state is removed rather than preserved.

Home can continue to use the source-summary read model for lightweight previews and counts. That read model does not become the authority for a category hub.

## Category Ownership

### Books

The former local Sources shelf becomes the Books library and is fixed to `builtin:reading:local`.

It keeps book search, pagination, indexing state, Reading and Sentence Study entry, upload, and book collection organization. It no longer offers Audio or Comics selectors.

### Audiobooks

The unified audiobook library remains authoritative. It includes local/operator entries, RSS subscriptions, retained downloads where supported, add-file and add-RSS flows, playback, and unsubscribe behavior.

The local-source audiobook shelf is not a user-facing audiobook library.

### Podcasts

The Podcast hub remains authoritative for subscriptions, discovery, imports, downloads, favorites, playlists, and playback.

### Comics

The Comic library remains authoritative for the indexed comic catalog, progress, OCR, and refresh behavior. Scanner or import provenance is secondary metadata rather than a separate Comics Sources product.

## Architecture Rules

- Share category navigation chrome, route metadata, and terminology only.
- Keep queries, caches, mutations, empty states, and source management domain-owned.
- Do not create a generic all-media item schema or client-side union library.
- Do not make `/api/content/local-source-library` authoritative for Audiobooks, Podcasts, or Comics.
- Technical identifiers such as `source_id` and existing analytics event names may remain when they describe the backend boundary; user-facing labels must follow this document.
- Preserve account scoping, cache withdrawal, offline, and upload contracts in each existing domain module.

## Removed Product Surface

This clean cut removes:

- The Sources top tab and mobile tab.
- The generic Books / Comics / Audio shelf switcher.
- Home-owned Reading, Audiobook, and Visual Reading collection/detail views.
- User-facing `Reading Sources`, `Podcast Sources`, `Audiobook Sources`, and `Visual Reading` category names.
- Compatibility routes and helpers for `/sources`.

Renderer components that become unreachable after Home stops owning category details should be deleted unless another live surface imports them.

## Internationalization

All production locale catalogs must use the new user-facing terms. At minimum:

- `Sources` becomes `Library` in global navigation.
- `Reading Sources` becomes `Books`.
- `Podcast Sources` becomes `Podcasts`.
- `Audiobook Sources` becomes `Audiobooks`.
- `Visual Reading` becomes `Comics` when naming the Library category.

Learning-mode copy may still use `visual reading`, and technical error copy may still refer to a source when it truly means an unavailable origin.

## Verification

Add or update behavior coverage for:

- Web and Mobile Library navigation exposes exactly Books, Audiobooks, Podcasts, and Comics.
- The Library tab opens Books.
- Home category headers route to `/library`, `/audiobook`, `/podcast`, and `/comic` rather than nested Home views.
- The Audiobook hub shows RSS subscriptions and local entries from its unified read model.
- The Books library requests only `builtin:reading:local` and has no Audio or Comics shelf selector.
- Former `/sources` routes and route helpers are absent.
- RTL category navigation, active state, accessibility labels, and narrow-screen horizontal scrolling work.
- Locale key parity, generated message keys, typecheck, lint, focused behavior tests, and the matching Web/Mobile gate pass.

## Superseded Decisions

This document supersedes the route and product-surface decisions in `2026-05-17-nav-collection-renderers-design.md` that kept collection detail renderers inside Home. Its renderer-separation guidance remains useful only for components that still have live consumers during removal.
