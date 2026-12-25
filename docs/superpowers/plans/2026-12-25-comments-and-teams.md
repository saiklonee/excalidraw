# Comments and teams: implementation plan

**Goal:** releases 3 and 4 of `../specs/2026-12-25-more-features-design.md`, with one set of rules to publish.

**Order:** the rules of both and their tests come first, as they're what keeps drawings private.

## Where things are

- `users/{uid}/…` and `teams/{teamId}/…` have the same `folders`, `drawings` and `images`, and share one set of rules (`match /{space}/{spaceId}`), so that they can't drift apart. `createStore(db, id, "teams")` is the same store at another place.
- `…/drawings/{id}/comments/{commentId}`: `authorId`, `authorName`, `text`, `createdAt`, `editedAt?`, and `threadId` (`null` for the comment with the pin). A pin has `x`, `y` on the canvas, `element?: { id, x, y }` with its place on a shape as fractions, and `isResolved`.
- On the drawing: `share: "comment"`, `commentedAt` (the last comment), `callURL`.
- `users/{uid}/seenComments/{drawingId}`: `seenAt`. The dashboard counts comments since then, only for drawings with a later `commentedAt`.
- `teams/{teamId}`: `name`, `ownerId`. `members/{uid}`: `role`, `name`, `email` (as signed in with), `inviteCode`. `invites/{code}`: `role`, `teamName`; one at a time.
- `users/{uid}/teams/{teamId}`: which teams someone is in, as they can't be searched.
- Realtime Database: `teams/{teamId}` with `ownerId`, `invite`, `members` and `live/{drawingId}`, which is as `live/{uid}/{drawingId}`. Joining writes both places with the invite's code.

## Decisions

- Guests get the anonymous identity when they first write a comment, not when they open a link. Such an identity can't own drawings or join a team.
- An owner can remove others' comments, but not change what they say. A comment with replies leaves "Comment deleted" behind.
- Everyone who comments can resolve and reopen a thread.
- Team viewers can comment. Only the team's owner sees who's in it.
- Removing someone, or making them a viewer, also replaces the invite link: else they could come back with the old one.
- Live access is taken away before membership, and fails together with it: never the other way round.
- Moving a drawing to a team or back is a full copy, and only then the original is deleted. Comments and the link don't move along, and the dialog says so.
- Deleting an account deletes the teams it owns, and says so.

## Tasks

1. Rules for Firestore and the Realtime Database, with tests of all that's refused. The tests of the live version have to pass against them.
2. Comments: store, pins, threads, comment tool, Share choice, call link, new comments in the dashboard.
3. Teams: store, dashboard, members and invites, joining, editor, live, moving, AI apps, deleting an account.
4. Browser tests of both, privacy page, README, full checks.

## Review focus

- A shape with a pin is deleted, rotated or resized: the pin stays visible, at a sensible place.
- Commenting while anonymous sign-in is off: a message that says so, and the text isn't lost.
- Someone is removed from a team while they have a drawing open: they're shut out, with a message.
- A viewer opens a link to a drawing for editing: no save is tried.
- The network drops halfway through moving a drawing: nothing is lost.
