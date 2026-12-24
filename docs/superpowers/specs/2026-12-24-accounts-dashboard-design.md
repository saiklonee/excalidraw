# Accounts and dashboard: design

Status: approved 2026-12-24. Lines marked **(call)** are proposals, not something the owner asked for.

## Intent

The owner runs their own copy of Excalidraw on Vercel. They want anyone to be able to log in, see a dashboard with settings, organise drawings into folders, and open a file from there to edit it. Accounts live in the owner's own Firebase project.

## Goals

- Anyone can sign in. Signing in opens a dashboard.
- The dashboard has folders, files and settings.
- Clicking a file opens it in the editor, and changes save to the account.
- People without an account can still draw, as they do today. **(call)**

## Not in this version (call)

Sharing between accounts, teams, a trash folder, search, file thumbnails, live collaboration inside a saved file, and syncing the shape library.

## Must not happen

- One person can see or change another person's files.
- A drawing is lost, or silently overwritten by an older copy.
- A traffic spike costs the owner money.

## Constraints

- The site is static (React, Vite). There is no server, so Firestore security rules are what protect the data.
- The Firebase project already in the code belongs to the Excalidraw team. It keeps serving collaboration and share links and is not touched.
- Firebase's free plan has no file storage and sends 5 sign-in emails a day.
- The host serves a page only if it is listed in both `APP_ROUTES` and `vercel.json`; a test checks that they match.

## Approaches

1. **Firebase, free plan (recommended).** Google sign-in, everything in Firestore. No card. Over the daily limit, cloud saves pause until it resets. Images need size limits.
2. **Firebase, paid plan.** Adds email links and file storage. Needs a card, and has no hard spending cap.
3. **Supabase.** Proposed earlier. The owner chose Firebase instead.

The owner chose Firebase in their own account. Free plan is a **(call)**.

## What people see

### Signing in

- "Sign in" in the editor's menu and on the welcome screen opens a Google pop-up, then `/dashboard`.
- If the browser already holds a drawing, it asks once: "Add your current drawing to your account?" Adding copies it; the browser copy stays.
- While signed in, visiting `/` goes to the dashboard. Collaboration, share and library links still open normally. **(call)**
- Opening `/dashboard` or a file while signed out shows a sign-in page, then continues to where they were going.

### Dashboard: `/dashboard`

- Folders first, then files, newest first, with name and last edited time. A path at the top leads back up.
- "New" creates a file, which opens straight away, or a folder. Folders can sit inside folders, up to 10 deep. **(call)**
- Each item can be renamed, moved and deleted. A folder can't be moved into itself.
- Deleting asks first, says how many files go with a folder, and is permanent. **(call)**
- Has empty, loading, offline and error states, and works on a phone and in dark mode.

### Editor: `/edit?file=<id>`

- The normal editor, with the file name and a "Back to dashboard" button at the top.
- Saves by itself about 3 seconds after the last change, at least every 15 seconds while drawing, and when leaving. **(call)**
- Shows Saving, Saved, Offline, or "Couldn't save" with a retry.
- Leaving with unsaved changes warns first.
- A missing file, or someone else's, shows "File not found".

### Settings

- Display name, theme, language, sign out, and delete account.
- Delete account asks for a fresh Google sign-in, removes all files, folders and images, then the account.

## How saving stays safe

- A signed-in file never uses the browser's existing single-drawing slot. Unsynced changes go to a separate local draft per account and file, and are removed once saved.
- Every save checks the file's revision number in a transaction. If another device saved first, the local version becomes a second file, "Name (copy from this device)", and the user is told.
- Syncing between browser tabs is off for saved files. The revision check covers two tabs too.
- Signing out with unsaved changes warns first, then clears local drafts.

## Data

    users/{uid}                              display name, created
    users/{uid}/folders/{folderId}           name, parentId, updatedAt
    users/{uid}/drawings/{drawingId}         name, parentId, revision, chunkCount, updatedAt
    users/{uid}/drawings/{id}/chunks/{n}     compressed drawing, under 1 MB each
    users/{uid}/images/{fileId}              type, chunkCount
    users/{uid}/images/{id}/chunks/{n}       image bytes, under 1 MB each

- A Firestore document can't exceed 1 MB, hence the chunks. A drawing's chunks and revision are written together.
- Limits **(call)**: 5 MB per compressed drawing, 4 MB per image, 200 files per account. The app explains when one is reached.
- Images are uploaded once. Ones no file uses are removed when a file is deleted.

## Security

- Rules allow a signed-in user to read and write only below their own `users/{uid}`, and check field types and document size. Everything else is denied.
- Without a server, the 200-file limit is enforced by the app and not by the rules. Someone determined could use up the free allowance; saving would pause, with no bill.
- Files are not end-to-end encrypted. The owner can technically read them, and the sign-in page says so.
- A short privacy page is linked from sign-in, because the site stores names and emails. The owner supplies the contact address.

## Code

- New code goes in `excalidraw-app/accounts/` (sign-in, dashboard, settings, storage). The editor library in `packages/` stays unchanged.
- The config comes from `VITE_APP_ACCOUNTS_FIREBASE_CONFIG`. When it is empty, all account features are hidden and the site works as it does now.
- Firebase and the dashboard load only when needed, so visitors who only draw don't download them.
- Rules live in `firebase-accounts/`, apart from the existing `firebase-project/`.

## Testing

- Rules against the Firebase emulator, including one user trying to reach another's data.
- Unit tests for chunking, revision conflicts, moving folders, and drafts.
- Browser tests against the emulator: sign in, create a folder and file, draw, reload, delete.
- One check with the real project on a Vercel preview before going live.

## Order of work

1. Firebase setup, rules, sign-in.
2. Dashboard with folders and files.
3. Editing and saving files, images, drafts, conflicts.
4. Settings, delete account, privacy page.

Each step goes to a preview link. The live site changes only when the owner says so.

## The owner provides

A Firebase project with Google sign-in and Firestore turned on, its web config, the published rules (exact steps will be given), and a contact email for the privacy page.
