# Accounts and Dashboard Implementation Plan

> **For agentic workers:** use superpowers:executing-plans to work through this task by task.

**Goal:** Let anyone sign in with Google and manage drawings in folders, saved in the owner's Firebase project.

**Architecture:** A separate, lazily loaded area in `excalidraw-app/accounts/` serves `/dashboard`, `/edit` and `/privacy`. It has its own editor page built on `<Excalidraw>`, so the open whiteboard in `App.tsx` keeps its own storage and collaboration code. Firestore security rules protect the data, as there is no server.

**Tech stack:** React 19, TypeScript, SCSS, Firebase 11.3.1 (already installed), idb-keyval, Vitest, Firebase emulators, Playwright. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-24-accounts-dashboard-design.md`

## Global constraints

- `packages/` is not changed. No import of `accounts/` code that pulls in Firebase from the main bundle.
- With `VITE_APP_ACCOUNTS_FIREBASE_CONFIG` empty, the site behaves as it does now.
- Limits: 5 MB per compressed drawing, 4 MB per image, 200 files, folders 10 deep, chunks of 900 000 bytes.
- Saves: 3 s after the last change, at most 15 s apart, and when leaving.
- Before each commit: `pnpm test:typecheck`, eslint, and the tests (CLAUDE.md).

## Review focus

1. Two tabs or devices edit one file: both versions survive.
2. The connection drops mid-drawing, then the tab is closed: the draft is there on return.
3. A file is deleted elsewhere while open: the work is kept as a new file.
4. A folder is moved into its own descendant: refused.
5. Another account opens a copied `/edit?file=` link: "File not found", no data.

## Tasks

### Task 1: Pure logic

**Files:** `accounts/chunks.ts`, `accounts/tree.ts`, `accounts/types.ts`, tests in `tests/accounts/`.

**Produces:**

- `packScene(json: string): Promise<Uint8Array[]>`, `unpackScene(chunks: Uint8Array[]): Promise<string>` (gzip), `splitBytes`, `joinBytes`, `SceneTooLargeError`
- `getPath(folders, id): Folder[]`, `getDescendantFolderIds(folders, id): Set<string>`, `canMoveFolder(folders, id, targetId): boolean`, `getDepth(folders, id): number`

- [ ] Tests: round trip across several chunks and non-ASCII text; over 5 MB throws; moving into itself, a descendant, or past depth 10 is refused; a parent loop or missing parent doesn't hang.
- [ ] Implement, run, commit.

### Task 2: Rules and store

**Files:** `firebase-accounts/{firebase.json,firestore.rules,README.md}`, `accounts/{config,sdk,store}.ts`, `tests/accounts/store.emulator.test.ts` (skipped unless `FIRESTORE_EMULATOR_HOST` is set).

**Produces:** `createStore(db, uid): AccountStore` with `watchFolders`, `watchDrawings`, `createFolder`, `createDrawing`, `rename`, `move`, `deleteDrawings`, `deleteFolder`, `loadScene`, `saveScene` (throws `RevisionConflictError` / `DrawingMissingError`), `saveImage`, `loadImages`, `deleteEverything`.

- [ ] Tests: another user can't read, list or write; signed out can't either; oversized or mistyped documents are refused; save and load; stale revision throws and changes nothing; deleting a file keeps images another file uses; `deleteEverything` leaves nothing.
- [ ] Implement, run in the emulator, commit.

### Task 3: Saver and drafts

**Files:** `accounts/drafts.ts`, `accounts/saver.ts`, `tests/accounts/saver.test.ts`.

**Produces:** `class SceneSaver` with `change(scene)`, `flush()`, `retry()`, `dispose()`, `hasUnsavedChanges()`, and an `onStatus` callback giving `saved | saving | offline | error`.

- [ ] Tests with fake timers and a fake store: 3 s wait, 15 s ceiling, one save at a time, change during a save is saved after, conflict and missing file create "Name (copy from this device)", offline keeps the draft and retries, draft removed only when nothing newer is pending.
- [ ] Implement, run, commit.

### Task 4: Pages

**Files:** `accounts/{AccountsApp,SignInPage,Dashboard,Settings,EditorPage,PrivacyPage}.tsx`, `accounts/accounts.scss`, `app_routes.ts`, `vercel.json`, `vite.config.mts`, `App.tsx`, `AppMainMenu.tsx`, `AppWelcomeScreen.tsx`.

- [ ] Routes and rewrites (existing `appRoutes.test.ts` checks them); Firebase chunk left out of the offline precache.
- [ ] Sign-in, dashboard, settings, editor, privacy page; "Sign in" in the menu and welcome screen when accounts are on; `/` goes to the dashboard when signed in, unless it carries a link or `?whiteboard`.
- [ ] Offer once to add the browser's current drawing.
- [ ] Share links made from `/edit` point at `/`.

### Task 5: Browser test

**Files:** `firebase-accounts/e2e.mjs`.

- [ ] Against the emulators: sign in through the pop-up, folder, file, draw, reload, conflict in two tabs, offline and back, second account can't open the link, delete account. Phone and dark screenshots.
- [ ] Full suite, build with and without the config, commit, push to the preview branch.
