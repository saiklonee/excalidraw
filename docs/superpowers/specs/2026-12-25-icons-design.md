# Icons: design

## Why

Drawings that explain a system are clearer with the icons people know: AWS S3, PostgreSQL, Slack. Until now they had to be found elsewhere and pasted in as images.

## What people get

- An **Icons** button in the drawing opens a panel on the right, with a search and the groups AWS, Azure, Google Cloud, Databases, Logos and General.
- Clicking an icon puts it in a free place in view; dragging puts it where it's dropped. Its name is below it, in the hand-drawn font, and can be changed.
- An icon and its name are a group: they move, resize, copy and undo together. Arrows attach to the icon.
- It works on the whiteboard without signing in, and in the account editor.
- AI apps have them too: `find_icons` looks them up, and shapes of the type `icon` draw them.

## Approaches

- **An image and a text in a group (chosen).** Both are ordinary elements, so files open in any Excalidraw, and everything that works on images works on icons.
- **A new kind of element.** Tidier in code, but it touches the whole editor, and other versions of Excalidraw couldn't open the files.
- **Excalidraw libraries.** Already there, but they can't search thousands of icons, and load all at once.

## How

- `scripts/buildIcons.mjs` writes the icons to `public/icons` from npm packages, before each build. They aren't in git. `NOTICE.txt` lists where they come from and under which licenses. Names, search words and what comes first are in `scripts/iconNames.mjs`.
- The list is loaded when the panel is first opened, and each icon when it's shown. Neither is stored for offline use.
- An added icon is saved in the drawing like any image, once per drawing, so it stays the same if the set changes.
- `customData.icon` has the id. `customData.keepColors` stops dark mode from changing its colors. The build sets it unless much of the icon would be hard to see on a dark background, as with GitHub's.
- The server for AI apps reads the same files from `build/icons`. The code that makes the elements, `icons/iconElements.ts`, is shared.

## Not included

- People's own icons. Pasting an image does that already.
- Icons from Eraser: they aren't ours to copy.

The logos belong to their companies, which can have rules on how they're used.
