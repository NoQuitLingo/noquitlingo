# Mobile Sources IA Alignment Design

**Date:** 2026-04-14

## Goal

Align the mobile app's primary navigation and source-management information architecture with the web app by replacing the top-level `Library` and `Discover` tabs with a single top-level `Sources` workspace.

## Current Context

- Web already uses one top-level `Sources` entry and keeps `Library` and `Discover` as internal page tabs.
- Mobile currently exposes both:
  - top-level bottom tabs for `Library` and `Discover`
  - a unified `apps/mobile/app/sources.tsx` screen that already manages `library` and `discover` internally
- This creates IA drift: mobile treats `Library` and `Discover` as first-class destinations while web treats them as subviews of `Sources`.

## Design Decision

Adopt a single real mobile `Sources` workspace and remove `Library` / `Discover` as top-level mobile navigation destinations.

### Why this approach

- It matches the established web contract in `appTopNavConfig.ts` and the web nav playbook.
- It removes duplicated navigation layers instead of masking them with new labels.
- It keeps existing source-management behavior in one screen instead of splitting functionality across wrappers.
- The app is still pre-release, so we can prefer structural correctness over backward-compatibility shims.

## Navigation Model

### Top-level mobile tabs

The bottom tab bar should become:

- `Home`
- `Sources`
- `Review`
- `Stats`
- `Settings`

### Sources workspace

- `apps/mobile/app/sources.tsx` remains the single source-management workspace.
- `Library` and `Discover` remain valid only as internal subviews of that workspace.
- The default entry should be the `library` subview, matching web `/sources?tab=library`.

## Route Topology

### Real route entry points

- `/(tabs)/sources` becomes the only tab-level entry for source management.
- `/sources?tab=library|discover` remains the canonical internal route expression.

### Removed topology

These should stop existing as real top-level destinations:

- `/(tabs)/library`
- `/(tabs)/discover`

Given the project has no production users yet, we do not need to preserve wrapper aliases for historical compatibility.

## Semantic Rules

### Keep `Sources` as workspace language

Use `Sources` when referring to the top-level destination or return target.

Examples:

- `Return to Sources`
- `Go to Sources`
- `Open Sources`

### Keep `Library` / `Discover` as internal view language

Use `Library` and `Discover` only when referring to the subviews inside the `Sources` workspace.

Examples:

- `Go to Discover`
- `Find and subscribe in Discover, then open subscribed content in Library.`

### Do not over-normalize no-history CTA copy

The no-history home CTA copy already matches the web playbook and should stay action-oriented:

- `Discover sources first`
- `Find something to learn`

These describe user intent, not top-level IA labels.

## Affected Areas

### Navigation shell

- `apps/mobile/app/(tabs)/_layout.tsx`
- add `apps/mobile/app/(tabs)/sources.tsx`
- remove tab-level `library` / `discover` exposure

### Source workspace routing

- `apps/mobile/src/utils/mobileRouteMapper.ts`
- `apps/mobile/app/sources.tsx`
- `apps/mobile/app/reading/index.tsx`

### User-flow return targets and CTA text

- `apps/mobile/app/study/[id].tsx`
- `apps/mobile/app/nav.tsx`
- any remaining mobile `Open Source Library` / `Return to Library` / `Go to Library` strings tied to top-level navigation semantics

### Route-aware layout logic

- `apps/mobile/src/components/PlayerBar.tsx`

### Documentation

- `docs/playbooks/mobile-architecture.md`
- `docs/plans/2026-03-27-mobile-web-parity-plan.md`

## Error Handling And UX Constraints

- Deep-link and backend route normalization must always target `/sources?...`, never removed top-level `library` / `discover` routes.
- Empty-state CTAs should continue to land the user in the correct internal subview (`library` or `discover`) through query params.
- Page titles and button text should clearly distinguish workspace navigation from subview switching.

## Testing Strategy

### Required behavior checks

- backend `/sources?tab=library` maps to the unified mobile sources entry
- backend `/sources?tab=discover&source_type=...` maps to the unified mobile sources entry and preserves params
- bottom tab layout no longer exposes `Library` or `Discover`
- sentence-study fallback and completion CTAs return to `Sources`

### Verification commands

- focused route-mapper test run
- mobile TypeScript compile check
- existing mobile style audit

## Out of Scope

- Reworking source-management business logic
- Changing backend API contracts
- Re-designing the `SourcesScreen` discover/library feature set

## Success Criteria

- Mobile top-level IA matches web: one `Sources` workspace instead of separate `Library` and `Discover` tabs.
- All top-level navigation copy and return flows use `Sources` consistently.
- `Library` and `Discover` remain available only as internal `Sources` page states.
- Route normalization, CTA targets, and docs no longer assume `library` / `discover` are primary mobile destinations.
