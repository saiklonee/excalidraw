# Sharing and drawing together: design

## Why

Live drawing doesn't work on this site. It uses Excalidraw's own live service, which refuses the connection (403), so people who open a live link see the drawing as it was and nothing after that. Account drawings can't be shared at all, other than as a frozen copy.

The owner of the site wants people to draw together in a real, saved drawing, without the other person needing an account.

## What people get

- A **Share** button in the account editor, with one setting per drawing: **Only you**, **Anyone with the link can view**, or **Anyone with the link can edit**. "Only you" is the default.
- The link opens without signing in. Guests are asked for a name, and can skip that.
- Everyone sees changes within a moment, and who else is there. Those who can edit also show their cursor.
- It's one drawing: what a guest draws is saved in the owner's account, also when the owner isn't there.
- Turning sharing off, or changing it to view, takes effect right away for people who have it open.
- Turning on editing keeps a copy of the drawing as it was. The owner can go back to it from the Share dialog.
- Shared drawings are marked in the dashboard.
- AI apps can change a shared drawing while people are in it; their changes are merged in.
- On the whiteboard, **Share** offers to save the drawing to an account first, and then shares it. Starting to share takes an account; joining doesn't.

## Goals and limits

- No monthly cost, and no new company to depend on: it stays on Firebase's free plan.
- A guest can reach that one drawing and nothing else: no other drawings, folders, names of files, or settings.
- The free plan allows 100 connections at a time to the Realtime Database, and 10 GB of downloads a month. A tab only connects while a shared drawing is open, and disconnects when it's been hidden for a while. Past the limit, drawings still open and save; only the live part is missing, and the editor says so.

## Approaches

- **Our own Firebase, with its Realtime Database for the live part (chosen).** Free, the accounts and drawings are there already, and the same kind of rules protect it.
- **Excalidraw's room server on a rented machine.** The least new code, but another account and usually a monthly bill, and it knows nothing about who may view or edit.
- **WebSockets on Vercel.** On the free plan connections end every five minutes, and people in the same drawing can land on different servers, so it needs a paid or extra store in between.
- **Firestore alone.** Nothing new to switch on, but every cursor movement counts as a write, and the free 20,000 a day would go within minutes.

For the whiteboard, keeping separate live rooms next to shared drawings was considered. It would mean two systems, and a database that anyone on the internet can fill without signing in.

## How

### Access

- `users/{uid}/drawings/{id}` gets an optional `share`: `'view'` or `'edit'`. The link is `/shared?by={uid}&file={id}`; both ids are random and can't be listed.
- Firestore rules, for people other than the owner:
  - with `share` set: get the drawing and its `chunks`;
  - with `'edit'`: also save, by the same rules as the owner, but only `revision`, `saveId`, `chunkCount`, `imageIds` and `updatedAt`. Never the name, folder, `share` or kept copies.
- Images of an account are shared between its drawings, so guests don't get at them there. Sharing copies the drawing's images to `drawings/{id}/images`, and that's where everyone adds new ones from then on. Loading looks in both.
- The kept copy is `drawings/{id}/beforeSharing`, apart from the backup for AI apps, so that neither replaces the other. Only the owner can read or write it.

### Live part

- Realtime Database, under `live/{uid}/{drawingId}`:
  - `access`: `'view'` or `'edit'`. Only the owner can write it. It repeats `share`, as these rules can't read Firestore.
  - `members/{memberId}`: name, and whether they can edit. Removed when the connection drops.
  - `pointers/{memberId}`: the latest position and selection, replaced each time.
  - `elements/{elementId}`: the latest version of each element that isn't in the saved drawing yet. The rules refuse an older version than what's there.
- Reading takes `access` to be set, or being the owner. Writing `elements` and `pointers` takes `'edit'`, or being the owner. Rules limit the sizes.
- Received elements go through `restoreElements` and `reconcileElements`, like in Excalidraw's own collaboration. Nothing from `collab/` that depends on Socket.IO is reused.
- Turning sharing off removes `live/{uid}/{drawingId}` first and `share` second. If either fails, the dialog says that sharing is still on.

### Saving

- While others are there, one member with edit access saves for all, at most every 10 seconds and when leaving. What it saved is then removed from `elements`. If that member goes, or doesn't save within 30 seconds, another takes over.
- When a save finds a newer revision, a shared drawing merges the two and saves again. It doesn't make a "copy from this device".
- Someone who joins loads the saved drawing and what's in `elements`. So changes also survive everyone closing the tab at once.
- Guests don't get drafts in their browser.

### Whiteboard

- The live collaboration code and its use of Excalidraw's servers are removed from the site. Old `#room` links open a page that explains it.
- "Shareable link" for a frozen copy stays as it is.

## Switching it on

Done by the owner of the site in the Firebase console, before the release:

1. Create the Realtime Database, in Singapore (the closest it offers to Mumbai), locked. The location can't be changed later.
2. Publish `database.rules.json` there.
3. Publish the updated `firestore.rules`. The site as it is now keeps working with them.
4. Pass on the address of the database. It isn't a secret.

The privacy page is updated: what guests can see, and that the live part passes through Singapore.

## Tests

- Rules, on the emulators: what a stranger, a viewer, a guest who can edit and the owner can and can't do, in both databases, including after sharing is turned off.
- Merging and the choice of who saves: two people drawing at once, one leaving mid-change, an AI app saving in between, coming back after a lost connection.
- In real browsers: an owner and a signed-out guest see each other's shapes and images, both are there after a reload, a viewer can't change anything, and turning sharing off closes the guest's drawing.
- After the release, the same on the live site.

## Not included

- Inviting people by email, and separate rights per person.
- "Shared with me" in the dashboard: guests keep the link.
- A new link for the same drawing: sharing it again later brings back the same link, as in Google Docs.
- Comments, voice, and a full version history.
