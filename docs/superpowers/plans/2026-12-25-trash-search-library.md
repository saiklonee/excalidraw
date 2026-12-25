# Trash, search and library Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deleted things can be restored for 30 days, the dashboard finds things by name, and the shape library follows the account.

**Architecture:** The trash is an optional `trashedAt` on a drawing or folder; what's in a trashed folder is in the trash because of the folder. Search runs in the browser on the names that are loaded already. The library is one packed document in chunks, saved through an adapter for the editor's own `useHandleLibrary`.

**Tech Stack:** React, Firestore and its rules, Vitest with the Firebase emulators, Playwright

**Spec:** `docs/superpowers/specs/2026-12-25-more-features-design.md`, release 1

## Global Constraints

- New rules accept everything the live site writes.
- A drawing in the trash is never shared.
- Things are deleted for good after 30 days, by the owner's dashboard. The time comes from the server: a device with a wrong clock must not delete anything early.
- AI apps don't see the trash, and can't change what's in it.
- The whiteboard and guests keep their library in the browser.

## Review Focus

- A drawing that was trashed on its own, in a folder that's trashed later: restoring or deleting the folder leaves it in the trash.
- A restore on one device while another deletes for good: what's deleted is decided from what the server has then.
- A device with its clock in the future: nothing is deleted early.
- Two devices adding to the library at the same time, or one that's offline: both additions are kept.
- A library that couldn't be loaded: a new shape must not replace it.

### Task 1: Trash in the tree and the store

**Files:** Modify `firebase-accounts/firestore.rules`, `excalidraw-app/accounts/{types,tree,store}.ts`. Test `tests/accounts/{tree.test,store.emulator.test}.ts`

**Interfaces:**

- `Drawing.trashedAt: number | null`, `Folder.trashedAt: number | null`
- `tree.ts`: `isInTrash(folders, item): boolean`; `getContents(folders, drawings, folderId): { folders: Folder[]; drawings: Drawing[] }`, without what was trashed on its own; `TRASH_DAYS = 30`; `isExpired(item, now): boolean`
- `store.trash(type, id, sharedDrawingIds)`, `store.restore(type, id): Promise<ParentId>` (the top level if its folder is gone or in the trash), `store.deleteTrashed(ids, beforeDelete)`, `store.isDrawingInTrash(drawing): Promise<boolean>`

- [ ] Tests: `isInTrash` for an item, its folder and a folder above; loops; `getContents` skips what was trashed on its own
- [ ] Emulator tests: trash ends sharing; guests are shut out; restore; restore without its folder; `deleteTrashed` keeps what isn't in the trash anymore; rules refuse a made-up `trashedAt`, and `share` together with `trashedAt`
- [ ] Implement, run, commit

### Task 2: AI apps

**Files:** Modify `excalidraw-app/mcp/tools.ts`. Test `tests/mcpServer.emulator.test.ts`

- [ ] Test: a trashed drawing isn't listed; `read_drawing`, `edit_drawing` and `inFolder` say it's in the trash
- [ ] Implement, run, commit

### Task 3: Dashboard and editor

**Files:** Modify `accounts/{Dashboard,EditorPage,Editor,router,PrivacyPage}.tsx`, `accounts.scss`. Create `accounts/{Trash.tsx,search.ts,serverTime.ts}`. Test `tests/accounts/search.test.ts`

**Interfaces:** `searchItems(items, text)`; `getServerTime(): Promise<number>` from the `Date` of a request to the site; `TRASH_URL`

- [ ] Tests: accents, capitals, several words in any order
- [ ] Trash page with Restore, Delete forever, Empty trash; message with Undo; a question first only if something shared is in it
- [ ] Search box, `/` focuses it, results say where they are
- [ ] Opening a drawing that's in the trash offers to restore it
- [ ] Commit

### Task 4: Library

**Files:** Create `accounts/library.ts`, `accounts/LibraryOffer.tsx`. Modify `accounts/{store,Editor,Dashboard,AccountsApp}.ts*`, the rules. Test `tests/accounts/{library.test,store.emulator.test}.ts`

**Interfaces:** `store.loadLibrary(): Promise<{ revision: number; json: string } | null>`, `store.saveLibrary(json, baseRevision): Promise<number>`; `createLibrarySync(store): LibraryPersistenceAdapter & { add(items) }`

- [ ] Tests: additions from two devices are both kept; a removal isn't undone by another device; after a failed save the next one has it all; nothing is saved while the library couldn't be loaded
- [ ] Offer what's in the browser once per account, in the dashboard and in the editor
- [ ] Commit

### Task 5: Checks

- [ ] Browser test for all three, and screenshots on a phone's width and in the dark theme
- [ ] Full suite, types, lint; preview
