# Sharing and drawing together: implementation plan

**Goal:** A saved drawing can be shared by link, to view or edit, and people in it see each other's changes live.

**Architecture:** `share` on the drawing's Firestore document decides who may open it. The Realtime Database carries who's there, pointers, and the elements that aren't saved yet. One member's `SceneSaver` writes them to the drawing; saves that collide are merged.

**Tech stack:** Firebase 11.3 (Firestore, Realtime Database), React 19, Vitest, Playwright, Firebase emulators.

**Spec:** `docs/superpowers/specs/2026-12-25-live-drawing-design.md`

## Global constraints

- Free plan only: no Cloud Functions, no Cloud Storage.
- Live is off, and the Share button hidden, unless `databaseURL` is in `VITE_APP_ACCOUNTS_FIREBASE_CONFIG`.
- The new `firestore.rules` have to work with the version of the site that's live now.
- `firebase/database` loads only when a shared drawing is open.
- `accounts/store.ts` also runs on the server (MCP): no browser globals there.
- Run `pnpm test:typecheck` and `pnpm test:update` before committing.

## Review focus

- A guest with a view link tampers with requests: rules refuse every write.
- Someone deletes an element while another is offline: it stays deleted once they're back.
- Two people edit the same element at once: both end up with the same version.
- The one who saves closes the laptop: another takes over, nothing is lost.
- A shared drawing has images from before it was shared: guests see them.

## Task 1: Rules and storage for sharing

**Files:** `firebase-accounts/{firestore.rules,database.rules.json,firebase.json}`, `accounts/{store,types}.ts`, `mcp/tools.ts`, `tests/accounts/{sharing,store}.emulator.test.ts`

**Produces:** `Drawing.share: Share | null`, `Drawing.saveId`, `Drawing.beforeSharing: KeptVersion | null`; `store.setShare(id, share: "view" | "edit" | null)`, `store.loadBeforeSharing(id)`, `store.saveImage(image, sharedDrawingId?)`, `store.loadImage(id, drawingId?)`.

- [ ] Tests: what a stranger, viewer, editing guest and owner can and can't do, before and after sharing is turned off; images are copied on sharing; the kept version comes back; deleting a drawing or account leaves nothing behind.
- [ ] Implement, run on the emulators, commit.

## Task 2: Merging

**Files:** `accounts/live/merge.ts`, `tests/accounts/merge.test.ts`

**Produces:** `mergeSaved({ local, saved, base, appState })`, `revertElements(current, target)`, `getVersions(elements): Map<id, version>`.

- [ ] Tests: unsaved elements stay; what was deleted elsewhere goes, unless changed here since; the newer version wins; a deletion here wins over an older version there; reverting gives versions above the current ones.
- [ ] Implement, commit.

## Task 3: The saver in shared drawings

**Files:** `accounts/saver.ts`, `tests/accounts/saver.test.ts`

**Produces:** saver options `getTurn?: () => "save" | "wait" | "saved"`, `onConflict?: (latest) => void`, `onSaved?`, `getSaveId?`; methods `flush({ force })`, `uploadImage(image)`, `isUploaded(id)`.

- [ ] Tests: a collision is merged and saved again; no save while it's another's turn; force saves anyway; a copy brings its images along.
- [ ] Implement, commit.

## Task 4: The live session

**Files:** `accounts/live/{session,channel}.ts`, `tests/accounts/{session.test,channel.emulator.test}.ts`

**Produces:** `LiveChannel` (Realtime Database) and `LiveSession` (what to send, apply and save), tested against an in-memory channel.

- [ ] Tests: the review focus above, plus images held back until uploaded, take-over after 30 seconds, and no lasting back and forth over one element.
- [ ] Implement, commit.

## Task 5: Editor, share dialog, guest page

**Files:** `accounts/{EditorPage,ShareModal,SharedPage,Dashboard,AccountsApp,Settings,PrivacyPage,SignInPage,config,router}.tsx`, `app_routes.ts`, `vercel.json`

- [ ] Implement, check in the browser, commit.

## Task 6: Whiteboard

**Files:** `App.tsx`, `share/ShareDialog.tsx`, `components/*`, `data/{firebase,index}.ts`; delete `collab/` and its tests.

- [ ] Sharing goes through an account; old `#room` links explain themselves. Commit.

## Task 7: Browser test and full checks

**Files:** `firebase-accounts/{e2e.mjs,README.md}`

- [ ] Owner and signed-out guest: both see shapes and images live and after a reload; a viewer can't change anything; turning sharing off closes the guest's drawing.
- [ ] Type check, all tests, code style, preview.
