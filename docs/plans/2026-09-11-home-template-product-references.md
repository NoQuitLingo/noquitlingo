# Home template: product references

Research date: 2026-09-11. First-party product documentation only. This is a pattern-selection note, not evidence of conversion improvements or a pixel-accurate audit of authenticated products.

## Recommended pattern

Choose a **stable personal-library home with contextual setup**. Keep the same navigation, page header, section headings, and content-card grammar as a library grows. Guide an empty account toward adding a book or finding a podcast; replace each local empty state with actual content. Show Continue only when there is resumable activity. This is a design inference from the references below, not a claim that any one product implements LumoraLingo's exact state matrix.

## Selected concrete layout reference

**Select the official [shadcn Music example](https://v3.shadcn.com/examples/music), adapted as a media-library home.** The page is hosted in the v3 archive; this is a visual/layout reference, not a recommendation to install an older component stack. Its existing composition includes content-type tabs, a compact action toolbar, section headings, and artwork-led shelves. The official [reference image](https://v3.shadcn.com/examples/music-light.png) was visually inspected.

Use its content area, not its entire shell: preserve LumoraLingo's production top navigation instead of adding the example's Music menu and long playlist sidebar. Replace albums with actual book/podcast cover components, use existing semantic tokens and fonts, and keep headings at ordinary app-page scale. Do not copy the example's pink accent or its personalized recommendation claims.

For onboarding, use the compact, collapsible setup-guide presentation shown in [Shopify's official onboarding guidance](https://shopify.dev/docs/apps/design/user-experience/onboarding). Shopify recommends brief, direct setup and allowing optional onboarding to be dismissed. Its page explicitly says there is no ready-made Polaris setup-guide pattern; treat this as a behavioral/composition reference, not an installable template. The official setup-guide illustration was visually inspected.

For LumoraLingo, the guide should be a small area inside Home, not replace Home. “Add a book” and “Find podcasts” are alternatives, not two required checklist tasks. Once usable content exists, let the content occupy the primary space. No invented setup percentage, sample lesson, or mandatory goals.

Why this template over alternatives:

- The Music example matches a cover-led collection of books and podcasts.
- The current [shadcn dashboard-01](https://ui.shadcn.com/blocks) centers charts and a data table; that structure does not match the learner's primary task here.
- Shopify's setup guide supplies optional guidance, but its merchant dashboard is not the base layout for a reading/listening product.
- Readwise supplies the closest content-state model, but the cited docs are not a downloadable React template.

These are project-fit judgments, not measured usability results. The references do not prove a single universally “best” template.

## What changes from the rejected prototypes

Keep one recognizable home structure as content arrives. Drop large poetic welcome headlines, oversized floating cards, repeated zero-count messages, and a different hero composition for each inventory state. Use a compact Home heading and consistent add/find controls. Replace a local empty area with the relevant content shelf; show Continue only from real resumable activity. When everything is empty, use one focused start area rather than several competing empty panels. This follows Carbon's guidance to keep empty-state copy contextual and concise and avoid repeated empty-state noise. [Carbon empty states](https://carbondesignsystem.com/patterns/empty-states-pattern/)

The template-selection turn changed research notes only. The following review round explores the Shopify onboarding pattern in Storybook; production routes, dependencies, and account state remain unchanged.

## Shopify-inspired onboarding review

The user selected Shopify's onboarding pattern for exploration. Three new stories preserve a compact Home header and the production navigation. They differ in guidance placement and progressive disclosure, rather than palette or promotional copy.

Latest feedback prefers the inline guide but finds its “Your library” area strange. The inline version now suppresses the library heading, filters, icon, and repeated empty-state message while no content is available. With the guide visible, it is the sole onboarding surface. If dismissed, a compact add-content prompt remains; opening the global Add content panel suppresses that prompt to avoid duplicate actions. Once a book or podcast is added, or when inventory is preloaded, the library appears normally. The companion and focused-step variations are unchanged for comparison.

Inline cleanup verification: typecheck, package lint (existing warnings only), semantic-color guard, Storybook build, and formatting passed. Focused browser checks verified no empty library/filter controls, collapse, skip/reopen, add/cancel, book/podcast and preloaded inventory, completed setup, narrow layout, and unchanged alternative variations. No browser errors. Light empty, dark dismissed, and narrow empty captures were visually inspected. Artifacts: `C:/Users/operator/AppData/Local/Temp/lumora-inline-cleanup-OSCubd/`.

| Story                                                                                                           | Composition                                                                                      | Main tradeoff                                                   |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| [Inline setup guide](http://localhost:6006/?path=/story/prototypes-desktop-onboarding-guides--inline-checklist) | Closest to the reference: collapsible checklist above the library with the current task expanded | Guide consumes vertical space until collapsed or dismissed      |
| [Setup companion](http://localhost:6006/?path=/story/prototypes-desktop-onboarding-guides--setup-companion)     | Compact right-side guide alongside the library; stacks on narrow screens                         | Less prominent; on narrow screens the guide follows the library |
| [Focused steps](http://localhost:6006/?path=/story/prototypes-desktop-onboarding-guides--focused-steps)         | Small step rail and one active task inside a bounded Home panel                                  | Stronger guidance can feel more procedural                      |

The prototype skill keeps this local and disposable, using the user's Storybook workflow instead of a production route. Shared controls and task logic are reused, but each guide has its own composition. All three can be dismissed and reopened. Book and podcast entry are alternatives. The two setup milestones are usable content available and an item opened; these are not learning-progress metrics. Preloaded inventory starts at step two. The Storybook `initialInventory` control previews empty, books, podcasts, and both.

Add/follow actions immediately create labeled demo items in memory. Open shows a bounded destination handoff and does not play audio or record a learning session. The ordinary Add content control remains usable after setup completion or dismissal. No sample lesson, live upload, API call, provider configuration, or subscription is involved.

All stories use existing generated semantic colors and production navigation/Button components. The guide uses compact sans-serif app typography instead of the rejected large editorial hero. This is an interpretation of Shopify's guidance, not an official Polaris template or a claim of measured usability improvement.

Verification for this round: Web typecheck, package lint (113 existing unrelated warnings; zero errors), semantic color guard, and final Storybook build passed. Browser review captured six initial desktop Light/Dark states and three book-ready states at 1440×1024, checked all three layouts at 390×844, and exercised collapse/expand, dismiss/reopen, both content entry paths, two-step completion, adding content after dismissal, filters, variant switching, and nine preloaded-inventory cases. No browser console/page errors were recorded. Theme overviews and final progress/ready states were visually inspected.

Final artifacts: `C:/Users/operator/AppData/Local/Temp/lumora-onboarding-guides-MAgTin/`. A prior capture run was interrupted when the parallel static build triggered a development-preview reload; the final successful run started after the build finished. Run builds before interaction capture rather than concurrently against the same live Storybook server. Backend port 8000 was unavailable, so this is fixture-based Storybook evidence, not live-account or native-mobile verification.

## 1. Readwise Reader: content-based home sections

Reader documents preset views for Recently added, New in Feed, and Continue reading. Its home feed view shows unseen items with the newest first. Continue reading uses genuine reading progress and a recent-opened condition; its default excludes progress below 5% so a brief open-and-close does not look like active reading. [Default filtered views](https://docs.readwise.io/reader/guides/filtering/default-views)

Reader also directs beginners to the relevant content section, where instructions explain adding that content type (for example, PDF upload guidance in the sidebar). It seeds a getting-started article in the library. [Reader basics](https://docs.readwise.io/reader/docs/faqs)

Apply: separate content availability from learning activity. Books in the library do not automatically imply Continue reading. Put short import guidance beside the book area instead of changing the whole home. Do not copy the seeded lesson: the user explicitly rejected a trial read. Do not import Reader's 5% threshold into LumoraLingo without checking its actual resume semantics.

## 2. Feedly / Inoreader: direct acquisition inside a familiar shell

Feedly's Follow Sources entry opens a search for a website name or URL, then a match can be followed and placed in a folder. [Follow sources](https://docs.feedly.com/article/806-how-to-follow-sources)

Inoreader explains a stable layout of navigation, contextual sidebar, and reading panel. Adding the first feed is a direct Add feed action followed by source type and name/URL; collections help people who do not know a source, while an import option serves migrants. [Getting started with Inoreader](https://www.inoreader.com/blog/2024/11/getting-started-with-inoreader.html)

Apply: onboarding should lead to an actual content-acquisition action, not a decorative checklist. Offer a clear book-import action and podcast discovery/search action. Existing books should take precedence over an incomplete setup panel. Keep guidance optional and small. Do not copy RSS-builder, folder, or migration features that LumoraLingo does not support.

## 3. Pocket Casts: discovery and collection have different jobs

Pocket Casts separates Discover from followed podcasts. Users can search by show, creator, or feed URL, and can play an episode before deciding to follow the show. [Following podcasts](https://support.pocketcasts.com/knowledge-base/subscribing-to-podcasts/)

Its Podcasts tab is the collection of current follows, while newly released episode titles have a dedicated New Releases playlist. The cited collection documentation concerns its iOS/Android apps, not a desktop screenshot template. [Podcasts tab](https://support.pocketcasts.com/knowledge-base/podcasts-tab/)

Apply: an empty podcast collection needs an actionable Find podcasts state. Following a show and having an episode to resume are distinct facts. Show real followed-show artwork in the collection, and offer Continue listening only for real playback progress. Do not imply interest-based personalization for a brand-new account.

## Proposed state behavior (design inference)

| User situation                 | Home behavior                                                                                         |
| ------------------------------ | ----------------------------------------------------------------------------------------------------- |
| No books, no followed podcasts | One compact welcome/setup area with Add a book and Find podcasts; no progress widgets or fake content |
| Books only                     | Real book shelf; small podcast discovery invitation                                                   |
| Podcasts only                  | Real followed shows or available episodes; small book-import invitation                               |
| Both                           | Both content sections in the same shell                                                               |
| Resumable activity exists      | Continue section above the library, populated from actual activity                                    |
| Setup dismissed                | Retain normal add/find controls; do not repeatedly reopen onboarding                                  |

The last row is a recommendation for this project, not an observed product claim. First visit, content inventory, subscriptions, and resumable activity should be independent state dimensions, not mutually exclusive personas.
