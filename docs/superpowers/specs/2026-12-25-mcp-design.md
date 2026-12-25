# AI apps (MCP): design

Approved in conversation on 2026-12-25 ("Allow editing too").

## Why

People with an account describe a diagram to an AI app such as Claude, and it's drawn in their account.

## What people get

- **Settings → AI apps**: the site's MCP address (`https://<site>/mcp`) with a copy button, steps for Claude, and the connected apps, each with **Disconnect**.
- **Connecting**: the AI app opens `/connect` here. They sign in with Google and see who wants access to what, with **Allow** and **Cancel**.
- **Tools**: list folders and drawings, read a drawing, create a folder, create a drawing, edit a drawing (add, change and remove shapes). Results have a link to the drawing.
- **Undo**: before an app's first change to a version of theirs, that version is kept. The editor then offers **Restore my version** and **Keep changes**.
- **Open drawings update by themselves** when changed elsewhere, unless there are unsaved changes (then their version goes into a copy, as before).

## Not possible

- Deleting drawings or folders, other people's drawings, account changes.
- Changing locked shapes. Adding images. Live collaboration.

## Approaches

1. **A function next to the site that acts with the user's own Firebase sign-in** (chosen). The Firestore rules stay the only thing that decides what's allowed, and there's no key that opens everyone's drawings.
2. A function with a Firebase service account. Simpler sign-in, but that key can read all accounts, so a bug in our code would expose everyone.
3. A program each user installs. No server, but doesn't work with Claude on the web or phone, and is hard to set up.

## How it works

- `/mcp`, `/oauth/*` and the two `/.well-known/oauth-*` documents are one Vercel function. OAuth 2.1 with PKCE; apps identify themselves with a Client ID Metadata Document or dynamic registration.
- **Allow** sends the user's Firebase refresh token to the function, which seals it (AES-GCM, `MCP_SECRET`) into the code and tokens it gives the app. The function stores nothing. An access token lasts under an hour.
- `users/{uid}/connections/{id}` holds one document per connected app. It's checked on each tool call, so Disconnect works at once. A code works once; refresh tokens are replaced on use.
- Shapes are made and changed with `@excalidraw/element`, with a table of letter widths instead of a canvas.
- The kept version: `backup` on the drawing's document and `drawings/{id}/backup/{n}` for the data.

## Limits

500 shapes per call, 200 files per account (as in the app), 5 MB per drawing.
