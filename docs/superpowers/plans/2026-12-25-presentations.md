# Presentations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Frames are slides: ordered in a panel, presented full screen, and exported as PDF or PowerPoint.

**Architecture:** `excalidraw-app/slides/` works with the editor's API only, so that the whiteboard, the account's editor and guests share it. Presenting is view mode with the editor's own controls hidden, `setViewport` with a lock, and an overlay that takes clicks and swipes. Export renders each frame to a picture.

**Tech Stack:** React, `pdf-lib`, `pptxgenjs`, Vitest, Playwright

**Spec:** `docs/superpowers/specs/2026-12-25-more-features-design.md`, release 2

## Global Constraints

- No new database rules.
- The order is in the frame's `customData.slideOrder`; frames without one follow, top to bottom, then left to right.
- `pdf-lib` and `pptxgenjs` load only when exporting, and aren't precached.
- View-only guests can present and export, but not add or reorder.

## Review Focus

- A slide is deleted or moved by someone else while presenting: go on with the nearest one, end if there's none.
- The window changes size while presenting (full screen does that): the slide fits again.
- Leaving full screen with `Esc`, where the browser doesn't pass the key on: presenting ends.
- Typing in a field of the panel isn't taken as "next slide"; browser shortcuts keep working while presenting.
- Slides of different proportions in one PowerPoint file, which has a single size: centered, not stretched.

### Task 1: Order of slides

**Files:** Create `slides/slides.ts`. Test `tests/slides.test.tsx`

**Interfaces:** `getSlides(elements): Slide[]`, `getNewOrder(slides, id, toIndex): Map<string, number>`, `getSlideTitle(slide, index): string`, `getNewSlideBox(slides, elements, center): { x, y, width, height }`

- [ ] Tests: rows, given order first, ties, moving up and down, where a new slide goes

### Task 2: Panel

**Files:** Create `slides/SlidesPanel.tsx`, `slides/slides.scss`, `slides/renderSlide.ts`. Modify `App.tsx`, `components/AppMainMenu.tsx`, `accounts/Editor.tsx`

- [ ] Small pictures that follow the drawing, drag or buttons to reorder, click to go there, add a slide, make one from the selection

### Task 3: Presenting

**Files:** Create `slides/usePresentation.tsx`. Modify `accounts/{router,SharedPage,EditorPage,AccountsApp}.tsx` for `&present`

- [ ] Keys, clicks, swipes, laser, full screen, and the link that opens straight into the slides

### Task 4: Export

**Files:** Create `slides/exportSlides.ts`

- [ ] PDF with one page per slide in its own proportions; PowerPoint; progress shown in the panel

### Task 5: Checks

- [ ] Browser test: present with keys and laser, a guest's presentation link, both files opened and checked for pages and sizes; screenshots; full suite
