# Firebase for accounts

Security rules and emulator settings for accounts and saved drawings (`excalidraw-app/accounts`). “Shareable link” uses another Firebase project, see `firebase-project`.

## Setting up the project

1. In the [Firebase console](https://console.firebase.google.com), create a project.
2. **Authentication → Sign-in method**: turn on Google.
3. **Authentication → Settings → Authorized domains**: add the site's domain.
4. **Firestore Database**: create a database in production mode.
5. **Firestore Database → Rules**: paste `firestore.rules` and publish. Do this again whenever the file changes.
6. **Project settings → Your apps**: add a web app. Set its config, as JSON on one line, as `VITE_APP_ACCOUNTS_FIREBASE_CONFIG` where the site is built. Without it, accounts are off.

### Sharing and drawing together

Needs the Realtime Database as well. Without it, sharing is off and the rest works.

1. **Realtime Database**: create a database in locked mode. Its location can't be changed later.
2. **Realtime Database → Rules**: paste `database.rules.json` and publish. Do this again whenever the file changes.
3. Publish the current `firestore.rules` as well, if you haven't since sharing was added.
4. Add the database's address to the config of step 6, as `databaseURL`.

What a drawing looks like while people have it open is in `live/{owner}/{drawing}`: who's there, their pointers, and the elements that aren't in the saved drawing yet. One of those who have it open saves it to Firestore for all, and then removes those. Free of charge, 100 can be connected at once.

### Comments

Comments are in Firestore, in `comments` of each drawing. For people without an account to comment through a link that allows it, turn on **Authentication → Sign-in method → Anonymous**. Such an account can only write comments: the rules keep it out of everything else. Without it, those with a Google account can still comment.

## Teams

A team's drawings are in `teams/{team}` in Firestore, laid out as an account's are in `users/{account}`. Who's in it, as what, is in its `members`. The rules let people in with the code of an invite, which the team's owner can replace.

The Realtime Database can't look that up in Firestore, so `teams/{team}` there has a copy of the members' roles and the invite. The owner's browser corrects it when they open the team.

## AI apps

AI apps like Claude can use an account's drawings through [MCP](https://modelcontextprotocol.io), at `/mcp`. The server is in `excalidraw-app/mcp`; `pnpm build:mcp` bundles it, and `api/server.mjs` runs it on Vercel. It uses Firestore as the person who allowed the app, so the security rules apply to it as well.

It needs `MCP_SECRET` where it runs: a long random string (`openssl rand -base64 48`), which encrypts what the apps are given to get in. Changing it disconnects all apps. Without it, no app can connect.

## Testing

With the [Firebase CLI](https://firebase.google.com/docs/cli) and Java installed, from the root of the repository:

```bash
firebase emulators:exec --config firebase-accounts/firebase.json --project demo-excalidraw "pnpm vitest run excalidraw-app/tests/accounts excalidraw-app/tests/mcp"
```

`e2e.mjs`, `e2eSharing.mjs`, `e2eSlides.mjs`, `e2eComments.mjs` and `e2eTeams.mjs` test the pages in a browser, see the comment at the top of `e2e.mjs`.
