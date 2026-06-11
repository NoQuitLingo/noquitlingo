# Mobile Icon Source Workflow Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make Android mobile icon sizing traceable by generating the adaptive foreground PNG from committed SVG source.

**Architecture:** Store Lumora Lingo brand SVGs under `assets/brand/`. Generate `apps/mobile/assets/adaptive-icon.png` from `lumora-lingo-symbol-mono.svg` with a repository script, keeping the PNG canvas at 1024x1024 and shrinking only the visible foreground symbol.

**Tech Stack:** PowerShell 5.1, .NET `System.Drawing`, Expo mobile assets.

---

### Task 1: Add Source Assets

**Files:**
- Create: `assets/brand/lumora-lingo-symbol-mono.svg`
- Create: `assets/brand/lumora-lingo-app-icon-mono.svg`
- Create: `assets/brand/lumora-lingo-app-icon-dark.svg`

**Steps:**
1. Copy the original SVG artwork into `assets/brand/`.
2. Keep filenames stable so generated assets can reference one source of truth.

### Task 2: Add Mobile Icon Generator

**Files:**
- Create: `scripts/generate-mobile-icons.ps1`

**Steps:**
1. Read `assets/brand/lumora-lingo-symbol-mono.svg`.
2. Parse its simple path commands.
3. Render the symbol centered on a transparent 1024x1024 PNG.
4. Default the symbol height to 484px for safer Android rounded-mask padding.

### Task 3: Generate And Verify

**Files:**
- Modify: `apps/mobile/assets/adaptive-icon.png`

**Steps:**
1. Run `./scripts/generate-mobile-icons.ps1`.
2. Verify `adaptive-icon.png` remains 1024x1024.
3. Verify the non-transparent foreground bounds are smaller than the prior `444x563` footprint.
