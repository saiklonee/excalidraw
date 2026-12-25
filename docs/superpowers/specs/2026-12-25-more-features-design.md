# More features: design for the rest of the list

Status: waiting for the site owner's approval. Each release gets its own short implementation plan when it's its turn, and goes live only when the owner says so.

## Why

Excalidraw+ charges for features this site doesn't have. Sharing and drawing together, the first on the list, are live. This is the plan for the others: which to build, in what order, how, and which to leave out.

## Goals and limits

- No monthly cost: it stays within the free plans of Firebase and Vercel.
- Nobody needs an account to view, draw or comment through a link. Only owning drawings, or being in a team, takes one.
- Existing drawings and links keep working through every release.
- The owner publishes new database rules at most three times: with releases 1, 3 and 4. New rules accept everything the live site does, so they can be published before the release.

## Order

| Release | What | Size | New rules |
| --- | --- | --- | --- |
| 1 | Trash bin, dashboard search, library on every device | small | yes |
| 2 | Presentations, with PDF and PowerPoint export | medium | no |
| 3 | Comments | medium | yes, and one switch in Firebase |
| 4 | Teams | large | yes |

Release 1 comes first as it protects from losing work, and everything after it adds more to lose. Teams come last: they touch every part, and the others are of use without them.

## Release 1: trash, search, library

### Trash

- "Delete" in the dashboard moves to **Trash**, with **Undo** in the message that follows. Trash lists what's there with **Restore** and **Delete forever**, and has **Empty trash**.
- Things are deleted for good after 30 days. There's no server job for it: the dashboard does it when the owner opens it, and Trash says so.
- A folder goes as one item, with all that's in it. Restoring puts an item back where it was, or at the top level if that folder is gone.
- A shared drawing stops being shared when it goes to the trash, also if it's in a folder that does. Restored, it's "Only you".
- AI apps don't see what's in the trash, and can't change it.
- How: an optional `trashedAt` on the drawing or folder itself. What's inside a folder isn't written to; it's hidden because the folder is.

### Search

- A box above the list, that finds drawings and folders by name in all folders, and says where each is. Accents and capitals don't matter. `/` focuses it.
- How: in the browser. All names are loaded already.
- Not included: searching for text inside drawings. It would have to download all of them.

### Library on every device

- Shapes added to the library are there on every device the owner signs in on. What a browser already has is added on the first visit, after asking, as it may be someone else's computer.
- The whiteboard and guests keep a library in their browser, as now.
- How: `users/{uid}/library`, compressed and in pieces as drawings are, up to about 5 MB, with a revision. A save that finds a newer revision merges by item. Removed items are remembered for a while, so that another device doesn't bring them back.

## Release 2: presentations

- Each **frame** is a slide. A **Slides** panel lists them with small pictures; drag to reorder, click to go there. Without frames it offers to make one from the selection.
- **Present** goes full screen: arrow keys, space, a click or a swipe move on, `Esc` ends, and a laser pointer is one key away. The view glides from slide to slide.
- People with the link can present too. **Copy presentation link** opens straight into the slides.
- **Export** as PDF or PowerPoint, one page per slide. The slides are pictures: they look exactly right, but their text can't be edited in PowerPoint.
- How: the editor's own frames, view mode and `setViewport`. The order is kept in the frame's `customData`, and new ones follow top to bottom, then left to right. `pdf-lib` and `pptxgenjs` (both free, MIT) load only when exporting.
- Not included: speaker notes, and having others' screens follow the presenter.

## Release 3: comments

- A comment tool puts a pin on a shape or a spot. A pin opens a thread, with replies and **Resolve**. A pin on a shape moves with it.
- A new choice in Share: **Anyone with the link can comment**, between view and edit. People with view-only links don't see comments.
- Guests comment under the name they typed. They can change or delete their own comments, and the owner can delete any.
- The dashboard shows how many new comments each drawing has.
- How: `drawings/{id}/comments/{commentId}`, one document each, loaded live only while the drawing is open. To know who wrote what without a login, guests get an invisible identity from Firebase ("Anonymous" sign-in), which the owner turns on once in the console.
- Limits: 2,000 characters a comment, enforced by the rules. Someone with a link could still write many; turning sharing off stops that, and the owner can delete all by one person at once.
- Not included: emails about new comments, as sending them takes a paid service sooner or later, and mentions.

## Release 4: teams

- A **team** has its own folders and drawings, next to **My drawings** in the dashboard.
- The owner invites with a link, which can be replaced at any time. Joining takes signing in. Members are **Editor** or **Viewer**; the owner can change that or remove them.
- Drawings can be moved between a person's account and a team. They belong to the team then, and stay when a member leaves.
- Team drawings can be shared with a link like others, and members draw together in them.
- AI apps ask which teams they may use when connecting.
- How: `teams/{teamId}`, laid out as `users/{uid}` is, so that the store, editor and dashboard are reused with another starting point. Membership is in `teams/{teamId}/members/{uid}`. The Realtime Database can't read that, so its rules use a copy that the owner's browser keeps up to date.
- This is the riskiest one: a mistake in its rules could show one team's drawings to others. Its rules are written and tested before anything else in it.

## Left out, with what to do instead

- **Voice and screen sharing.** Calls between browsers fail on many office and mobile networks without a paid relay server. Instead, release 3 adds a **call link** to a shared drawing: paste a Google Meet or Zoom link, and everyone gets a **Join call** button.
- **More AI in the site.** The built-in AI buttons go to Excalidraw's service, which we don't control. Our own would need a paid key, and anyone's use would be on the owner's bill. The Claude connection already makes and edits diagrams, at no cost to the site.

## Free limits

Firestore allows 50,000 reads and 20,000 writes a day, and 1 GB in all. Trash keeps things up to 30 days longer, and comments add a read each time a drawing with them is opened. For a small number of people that's far within the limits. A team of dozens who draw all day could reach them; saving then fails for the rest of the day, with a message and the work kept in the browser. The way out is Firebase's pay-as-you-go plan.

## Approaches considered

- **Trash as a separate place** that items are copied to: a drawing has up to 20 parts and images, and a copy that stops halfway loses some. A mark on the item can't.
- **Slides as a separate kind of file**: it would double the editor. Frames are there, and people know them.
- **Comments as shapes in the drawing**: nothing new to store, but whoever comments would need to be able to edit, and exports would have them.
- **Comments only for people who sign in**: simpler rules, but it goes against links that work without a login.
- **Teams as folders shared with people**: smaller at first, but the drawings would hang on one person's account and go when it does.

## Checks for every release

Tests of the logic, rules tests against a local Firebase that also try what must be refused, a browser test as a signed-in owner with a signed-out guest, and the full existing suite. Then a preview, and the owner's go-ahead.
