# Library Information Architecture

## Problem

LumoraLingo currently presents `Sources` as both a primary product area and a technical origin concept. Home also opens `Reading Sources`, `Audiobook Sources`, and `Visual Reading` collection views that duplicate only part of the dedicated Podcast, Audiobook, and Comic experiences.

That split creates two user-visible libraries with different data contracts. In particular, the generic local-source shelf reads only scanner-managed local audiobook files, while the dedicated Audiobook library also includes RSS subscriptions. A subscribed audiobook can therefore appear from Home and disappear from Sources > Audio even though both surfaces look like the same product.

The product is not released, so this migration is a clean cut. There are no redirects or aliases for the former user-facing Sources routes.

## Decision

Use **Library** as the single user-facing entry point for owned, imported, or followed learning content.

On Web/Desktop, Library has three **categories**:

- **Books**
- **Audiobooks**
- **Comics**

**Podcasts** is a separate top-level destination immediately after Library. Each destination opens its domain-owned hub. Shared navigation owns only switching and visual consistency; it does not aggregate domain data or behavior into a generic library service.

Use **source** only for an item's origin or acquisition channel, such as an uploaded file, a server folder, or an RSS feed. Source management belongs inside the relevant domain hub's add/manage flow and may appear as provenance metadata. `Source` is not a top-level destination or a synonym for content.

Use **collection** only for user- or system-defined groupings within a category, such as book collections. Do not call the four Library categories collections in user-facing copy.

## Canonical Navigation

### Web and desktop shell

| User destination | Canonical route | Domain owner          |
| ---------------- | --------------- | --------------------- |
| Library / Books  | `/library`      | local reading library |
| Audiobooks       | `/audiobook`    | audiobook library     |
| Comics           | `/comic`        | comic library         |
| Podcasts         | `/podcast`      | podcast hub           |

The route hierarchy stays domain-oriented internally. A shared Library category control groups Books, Audiobooks, and Comics without forcing one route tree or one data model. Podcasts remains domain-oriented and uses its own top-level entry.

The global top navigation places `Podcasts` immediately after `Library`. Library points to `/library` and is active in the three Library category hubs where global navigation is shown; Podcasts points to `/podcast` and is active throughout the Podcast shell.

On Web/Desktop, Books, Audiobooks, and Comics are peer Library roots. Their shared category navigation is the visible orientation, so category roots do not render a local Back action or repeat the category name as a visible hero title. Podcasts is a separate peer of Library, keeps its domain subnavigation, and likewise does not add a root Back action. Each root retains one screen-reader heading and begins with a compact summary/action toolbar or domain subnavigation. Back controls remain reserved for item/detail or immersive descendant states. Shared chrome owns viewport, content rail, gutters, and action hierarchy, while domain modules continue to own their data and body layouts.

Remove the `/sources` route. Do not redirect it.

### Mobile shell

The bottom navigation places `Podcasts` immediately after `Library`. `Library`, implemented by `/(tabs)/library`, opens Books and retains the Books, Audiobooks, and Comics roots in one native horizontal pager without leaving the selected bottom tab. A press or left/right swipe changes category without remounting a shelf; inactive panes remain mounted but non-interactive and hidden from accessibility. The `category` route parameter is an entry/deep-link command rather than in-hub selection state or a choice of which root is mounted. Presses and swipes stay local instead of round-tripping through route params. The `/podcast` root is hosted by the Podcast tab. Audiobook and Comic data, actions, and descendant routes remain domain-owned.

Books, Audiobooks, and Comics use the same compact root pattern: the same shared pager/tab treatment as Podcast and a 16-point content rail, no root Back action or repeated visible hero title, then a single row of search and compact actions, collection filters with counts (no separate item-summary label), and a two-column cover shelf where applicable. Their cold-loading cover cards share one skeleton geometry so changing category does not visually substitute a different placeholder. Books and Audiobooks use the shared icon-plus-`Add` action. Comics does not expose Add until a supported comic upload flow exists. Comic progress is expressed as page position text, not a second progress bar, and start/resume actions are not repeated below the cover; safe domain status or problem copy belongs on the cover.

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

The unified audiobook library remains authoritative. It includes local/operator entries, RSS subscriptions, retained downloads where supported, add-file and add-RSS flows, playback, unsubscribe behavior, client-side metadata search, and account-scoped collection filtering for local indexed audiobooks.

The local-source audiobook shelf is not a user-facing audiobook library. RSS entries remain in All/search and outside local indexed collection membership.

### Podcasts

The Podcast hub remains authoritative for subscriptions, discovery, imports, downloads, favorites, playlists, and playback.

### Comics

The Comic library remains authoritative for the indexed comic catalog, progress, OCR, and refresh behavior. It projects account-scoped local collection metadata over the domain catalog and supports client-side title/format search without replacing that catalog. Scanner or import provenance is secondary metadata rather than a separate Comics Sources product.

## Architecture Rules

- Share Library category chrome among Books, Audiobooks, and Comics; Podcasts owns top-level chrome plus its domain subtabs.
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

- Web and Mobile Library category navigation exposes exactly Books, Audiobooks, and Comics; each global navigation places Podcasts immediately after Library.
- The Mobile Library tab opens Books, retains all three category roots, supports tab presses and horizontal swipes without remounting them, and uses one shared cover-grid loading skeleton; the Podcasts tab hosts `/podcast`.
- Mobile Books and Audiobooks share the icon-plus-`Add` action; Comics has no Add action until comic upload is supported.
- Mobile Audiobooks and Comics expose search and account-scoped collection filtering over their domain-owned catalogs.
- Mobile comic cards use one aligned cover grid, place safe status/problem copy on the cover, and omit redundant progress bars and start/resume actions.
- Home category headers route to the Books/Audiobooks/Comics states of `/(tabs)/library` or to the top-level `/podcast` tab rather than nested Home views.
- The Audiobook hub shows RSS subscriptions and local entries from its unified read model.
- The Books library requests only `builtin:reading:local` and has no Audio or Comics shelf selector.
- Former `/sources` routes and route helpers are absent.
- RTL category navigation, active state, accessibility labels, and narrow-screen horizontal scrolling work.
- Locale key parity, generated message keys, typecheck, lint, focused behavior tests, and the matching Web/Mobile gate pass.

## Superseded Decisions

This document supersedes the route and product-surface decisions in `2026-05-17-nav-collection-renderers-design.md` that kept collection detail renderers inside Home. Its renderer-separation guidance remains useful only for components that still have live consumers during removal.
